import { exec, execFile } from "child_process";
import express, { Request, Response } from "express";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, extname, join, relative, resolve } from "path";
import { promisify } from "util";

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);
const app = express();
app.use(express.json({ limit: "50mb" }));

const PORT = process.env.PORT || 9000;
const COMPILE_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BUFFER_BYTES = 10 * 1024 * 1024;

interface CompileFile {
  filename: string;
  data: string; // base64-encoded binary
}

interface CompileRequest {
  source: string;
  entrypoint?: string; // defaults to "main.tex"
  files?: CompileFile[];
}

function quote(arg: string): string {
  return `"${arg.replace(/"/g, '\\"')}"`;
}

// Auto-detect when a document needs the latex -> dvips -> ps2pdf pipeline.
// TODO: support user-selectable compiler (pdflatex / xelatex / lualatex / latex+dvips)
// like Overleaf does — would replace this regex with an explicit Document.Engine field.
function needsDvipsPipeline(source: string): boolean {
  const dvipsPackagePattern =
    /\\usepackage(?:\[[^\]]*])?\{[^}]*\b(?:tree-dvips|lingmacros)\b[^}]*\}/m;
  return dvipsPackagePattern.test(source);
}

// fontspec can only run under XeTeX or LuaTeX. It may be required by the
// entrypoint itself or by an uploaded .tex/.sty/.cls file, so inspect all
// text sources available to the compiler. Prefer XeLaTeX because it is
// available in the compiler image and handles installed and uploaded OpenType
// fonts without requiring a document-level compiler setting.
function needsXeLatex(source: string, files: CompileFile[] | undefined): boolean {
  const fontspecPattern =
    /\\(?:usepackage|RequirePackage)(?:\[[^\]]*])?\{[^}]*\bfontspec\b[^}]*\}|\\(?:setmainfont|setsansfont|setmonofont|newfontfamily|newfontface)\b/m;

  if (fontspecPattern.test(source)) return true;
  if (!files) return false;

  return files.some((file) => {
    if (
      typeof file.filename !== "string" ||
      typeof file.data !== "string" ||
      !/\.(?:tex|sty|cls)$/i.test(file.filename)
    ) {
      return false;
    }

    return fontspecPattern.test(Buffer.from(file.data, "base64").toString("utf-8"));
  });
}

function hasPdflatexFriendlyGraphicAssets(
  files: CompileFile[] | undefined,
): boolean {
  if (!files || files.length === 0) return false;

  return files.some((file) => {
    const lower = file.filename.toLowerCase();
    return (
      lower.endsWith(".png") ||
      lower.endsWith(".jpg") ||
      lower.endsWith(".jpeg") ||
      lower.endsWith(".pdf")
    );
  });
}

function shouldTryDvipsFallback(
  source: string,
  files: CompileFile[] | undefined,
  error: unknown,
): boolean {
  if (hasPdflatexFriendlyGraphicAssets(files)) return false;

  const errorText = String(error ?? "");
  if (needsDvipsPipeline(source)) return true;

  return (
    errorText.includes("tree-dvips") ||
    errorText.includes("lingmacros") ||
    errorText.includes("Unknown graphics extension")
  );
}

function injectPlaceholderMacro(source: string): string {
  if (/\\(?:providecommand|newcommand)\{\\placeholder\}\[1\]/.test(source)) {
    return source;
  }

  const placeholderDefinition = "\\providecommand{\\placeholder}[1]{}\n";
  const documentClassMatch = /\\documentclass(?:\[[^\]]*])?\{[^}]+\}/.exec(
    source,
  );
  if (documentClassMatch) {
    const insertIndex = documentClassMatch.index + documentClassMatch[0].length;
    return `${source.slice(0, insertIndex)}\n${placeholderDefinition}${source.slice(insertIndex)}`;
  }

  const beginDocumentMatch = /\\begin\{document\}/.exec(source);
  if (beginDocumentMatch) {
    return `${source.slice(0, beginDocumentMatch.index)}${placeholderDefinition}${source.slice(beginDocumentMatch.index)}`;
  }

  return `${placeholderDefinition}${source}`;
}

async function runCommand(command: string, cwd: string): Promise<void> {
  await execAsync(command, {
    cwd,
    env: {
      ...process.env,
      // Allow TeX to resolve \input/\include files from any nested folder in the compile workspace.
      TEXINPUTS: `${cwd}//:`,
    },
    timeout: COMPILE_TIMEOUT_MS,
    maxBuffer: MAX_OUTPUT_BUFFER_BYTES,
  });
}

function collectIncludeDirectories(
  workDir: string,
  files: CompileFile[] | undefined,
): string[] {
  const dirs = new Set<string>([workDir]);

  if (!files || files.length === 0) return [...dirs];

  for (const file of files) {
    const filename = file.filename?.trim();
    if (!filename) continue;
    const filePath = resolveFilePath(workDir, filename);
    if (!filePath) continue;
    dirs.add(dirname(filePath));
  }

  return [...dirs];
}

// latexmk wrappers
async function compileWithPdfLatex(
  texFile: string,
  workDir: string,
): Promise<void> {
  const cmd = [
    "latexmk",
    "-pdf",
    "-interaction=nonstopmode",
    "-no-shell-escape",
    "-halt-on-error",
    `-outdir=${quote(workDir)}`,
    quote(texFile),
  ].join(" ");

  await runCommand(cmd, workDir);
}

// Custom classes and packages (for example unicode-math) can load fontspec
// indirectly, which is not reliably discoverable from the uploaded source.
// The package error is unambiguous, so retry once with XeLaTeX in that case.
function shouldTryXeLatexFallback(error: unknown): boolean {
  const execError = error as { stdout?: unknown; stderr?: unknown };
  const errorText = [error, execError?.stdout, execError?.stderr]
    .filter((value) => value !== undefined)
    .map(String)
    .join("\n");

  return (
    errorText.includes("Package fontspec Error") ||
    errorText.includes("cannot-use-pdftex")
  );
}

async function compileWithXeLatex(
  texFile: string,
  workDir: string,
): Promise<void> {
  const cmd = [
    "latexmk",
    "-xelatex",
    "-interaction=nonstopmode",
    "-no-shell-escape",
    "-halt-on-error",
    `-outdir=${quote(workDir)}`,
    quote(texFile),
  ].join(" ");

  await runCommand(cmd, workDir);
}

async function compileWithDvips(
  texFile: string,
  workDir: string,
): Promise<void> {
  const cmd = [
    "latexmk",
    "-pdfdvi",
    "-interaction=nonstopmode",
    "-no-shell-escape",
    "-halt-on-error",
    `-outdir=${quote(workDir)}`,
    quote(texFile),
  ].join(" ");

  await runCommand(cmd, workDir);
}

// Resolves a filename to a safe path inside workDir, or null if the name looks suspicious.
function resolveFilePath(workDir: string, filename: string): string | null {
  if (/[\x00-\x1f\x7f-\xff\\%]/.test(filename)) return null;
  if (
    filename.startsWith("/") ||
    filename.includes("..") ||
    filename.includes("//")
  )
    return null;
  if (filename.endsWith("/")) return null;

  const resolved = resolve(workDir, filename);
  if (!resolved.startsWith(workDir + "/")) return null;

  return resolved;
}

async function prepareEpsGraphics(
  workDir: string,
  source: string,
  epsFiles: ReadonlyMap<string, string>,
): Promise<string> {
  if (epsFiles.size === 0) return source;

  const stagingDir = mkdtempSync(join(workDir, "eps-"));
  const output = join(stagingDir, "converted.pdf");
  const extensions = new Set([".eps"]);
  const deadline = Date.now() + COMPILE_TIMEOUT_MS;

  for (const filePath of epsFiles.keys()) {
    const extension = extname(filePath);
    extensions.add(extension);
    const timeout = deadline - Date.now();
    if (timeout <= 0) continue;

    const input = relative(workDir, filePath);
    try {
      // epstopdf also handles DOS EPS files with binary previews and bounding boxes at EOF.
      await execFileAsync(
        "epstopdf",
        ["--restricted", "--safer", `--outfile=${relative(workDir, output)}`, "--", input],
        { cwd: workDir, timeout, maxBuffer: MAX_OUTPUT_BUFFER_BYTES },
      );
      renameSync(output, filePath);
    } catch {
      // An unused image should not break compilation. If it is used, the PDF
      // graphics rule below reports the unreadable image at the LaTeX source line.
      console.warn(`[compiler] Could not convert EPS graphic: ${input}`);
      rmSync(output, { force: true });
    }
  }

  // Both PDF drivers can read PDF data under the original filename. Register
  // the rules after graphics packages finish setup, without enabling shell escape.
  const rules = [...extensions]
    .map((ext) => `\\DeclareGraphicsRule{${ext}}{pdf}{${ext}}{}`)
    .join("");
  return [
    "\\makeatletter\\AddToHook{begindocument/end}{\\@ifpackageloaded{graphics}{",
    rules,
    `\\g@addto@macro\\Gin@extensions{,${[...extensions].join(",")}}`,
    "}{}}\\makeatother ",
    source,
  ].join("");
}

app.post("/compile", async (req: Request, res: Response) => {
  const { source, entrypoint, files } = req.body as CompileRequest;

  if (!source || typeof source !== "string") {
    res.status(400).json({ error: "Missing or invalid source field" });
    return;
  }

  const entrypointName =
    entrypoint && typeof entrypoint === "string" ? entrypoint : "main.tex";
  // baseName is used to locate the OUTPUT pdf + log files, which latexmk
  // writes to --outdir using the entrypoint's BARE BASENAME (no directory
  // segment). When the entrypoint is nested (e.g. "lol/main.tex"), the
  // input goes into workDir/lol/main.tex but pdflatex still writes the
  // outputs as workDir/main.pdf and workDir/main.log. Without stripping
  // the directory here, existsSync(pdfFile) always returns false for
  // nested entrypoints and the response falls through to the "PDF not
  // generated — check LaTeX source" branch even though pdflatex actually
  // succeeded. Symptom: every doc with an entrypoint inside a folder
  // failed to compile with that generic 422 message.
  const baseName = entrypointName
    .replace(/^.*\//, "")
    .replace(/\.tex$/, "");

  const workDir = mkdtempSync(join(tmpdir(), "latex-"));

  try {
    const texFile = join(workDir, entrypointName);
    const pdfFile = join(workDir, `${baseName}.pdf`);
    const compileSource = injectPlaceholderMacro(source);
    const epsFiles = new Map<string, string>();

    // Write auxiliary files before the main source so they're available during compilation
    if (files && Array.isArray(files)) {
      for (const file of files) {
        // Accept empty file data (""), only reject non-strings
        if (typeof file.filename !== "string" || typeof file.data !== "string")
          continue;

        const filePath = resolveFilePath(workDir, file.filename);
        if (!filePath) {
          console.warn(`[compiler] Rejected unsafe filename: ${file.filename}`);
          continue;
        }

        mkdirSync(dirname(filePath), { recursive: true });
        writeFileSync(filePath, Buffer.from(file.data, "base64"));
        if (extname(filePath).toLowerCase() === ".eps") {
          epsFiles.set(filePath, file.data);
        }
      }
    }

    mkdirSync(dirname(texFile), { recursive: true });
    const includeDirs = collectIncludeDirectories(workDir, files);

    const prefersXeLatex = needsXeLatex(source, files);
    const useDvips = !prefersXeLatex && needsDvipsPipeline(source) &&
      !hasPdflatexFriendlyGraphicAssets(files);
    const engineSource = useDvips
      ? compileSource
      : await prepareEpsGraphics(workDir, compileSource, epsFiles);
    writeFileSync(texFile, engineSource, "utf-8");

    if (prefersXeLatex) {
      console.log("[compiler] Selected XeLaTeX for fontspec document");
      await compileWithXeLatex(texFile, workDir);
    } else if (useDvips) {
      await compileWithDvips(texFile, workDir);
    } else {
      try {
        await compileWithPdfLatex(texFile, workDir);
      } catch (pdfLatexError: unknown) {
        if (shouldTryXeLatexFallback(pdfLatexError)) {
          console.log("[compiler] Retrying with XeLaTeX after fontspec error");
          await compileWithXeLatex(texFile, workDir);
        } else if (shouldTryDvipsFallback(source, files, pdfLatexError)) {
          for (const [filePath, data] of epsFiles) {
            writeFileSync(filePath, Buffer.from(data, "base64"));
          }
          writeFileSync(texFile, compileSource, "utf-8");
          await compileWithDvips(texFile, workDir);
        } else {
          throw pdfLatexError;
        }
      }
    }

    if (!existsSync(pdfFile)) {
      const logFile = join(workDir, `${baseName}.log`);
      const log = existsSync(logFile)
        ? readFileSync(logFile, "utf-8")
        : "PDF not generated — check LaTeX source";
      res.status(422).json({ error: log });
      return;
    }

    const pdf = readFileSync(pdfFile);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Length", pdf.length.toString());
    res.send(pdf);
  } catch (err: unknown) {
    const logFile = join(workDir, `${baseName}.log`);
    const log = existsSync(logFile)
      ? readFileSync(logFile, "utf-8")
      : String(err);
    res.status(422).json({ error: log });
  } finally {
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {}
  }
});

app.get("/health", (_req, res) => res.json({ status: "ok" }));

app.listen(PORT, () => {
  console.log(`latex-compiler listening on port ${PORT}`);
});
