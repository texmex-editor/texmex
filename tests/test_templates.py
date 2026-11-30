"""Templates: instantiation, save-as-template, delete, and the auth gate."""
import requests

from conftest import BASE_URL, PNG_HEADER, create_document, upload_file, list_files, register_user


def test_instantiation_classifies_files(alice):
    templates = alice.get(f"{BASE_URL}/api/templates").json()
    article = next((t for t in templates if t["slug"] == "article-basic"), None)
    if article is None:
        import pytest
        pytest.skip("article-basic template not seeded")

    doc = create_document(alice, "from-article", template_id=article["id"])
    files = list_files(alice, doc["id"])
    main = next((f for f in files if f["filename"] == "main.tex"), None)
    assert main is not None and main["isCollaborative"] is True

    bib = next((f for f in files if f["filename"] == "references.bib"), None)
    if bib is not None:
        assert bib["isCollaborative"] is True


def test_save_as_then_instantiate_roundtrip(alice):
    doc = create_document(alice, "roundtrip-src")
    doc_id = doc["id"]
    upload_file(alice, doc_id, "main.tex",
                b"\\documentclass{article}\\begin{document}RT\\end{document}").raise_for_status()
    bib = upload_file(alice, doc_id, "refs.bib", b"@book{x,title={Y}}")
    bib.raise_for_status()
    files = list_files(alice, doc_id)
    file_ids = [f["id"] for f in files]

    tmpl = alice.post(f"{BASE_URL}/api/documents/{doc_id}/save-as-template",
                      json={"title": "RT Template", "category": "article", "isPublic": False,
                            "fileIds": file_ids})
    assert tmpl.status_code == 201
    tmpl_id = tmpl.json()["id"]

    new_doc = create_document(alice, "from-rt", template_id=tmpl_id)
    new_files = sorted(f["filename"] for f in list_files(alice, new_doc["id"]))
    assert "main.tex" in new_files and "refs.bib" in new_files


def test_delete_user_template(alice):
    doc = create_document(alice, "del-src")
    upload_file(alice, doc["id"], "main.tex", b"\\documentclass{article}\\begin{document}D\\end{document}").raise_for_status()
    main_id = next(f["id"] for f in list_files(alice, doc["id"]) if f["filename"] == "main.tex")
    tmpl_id = alice.post(f"{BASE_URL}/api/documents/{doc['id']}/save-as-template",
                         json={"title": "Deletable", "category": "article", "isPublic": False,
                               "fileIds": [main_id]}).json()["id"]
    r = alice.delete(f"{BASE_URL}/api/templates/{tmpl_id}")
    assert r.status_code == 200


def test_system_template_not_deletable(alice):
    templates = alice.get(f"{BASE_URL}/api/templates").json()
    system = next((t for t in templates if t.get("isSystem")), None)
    if system is None:
        import pytest
        pytest.skip("no system template seeded")
    r = alice.delete(f"{BASE_URL}/api/templates/{system['id']}")
    assert r.status_code in (403, 404)


def test_anonymous_locked_out_of_templates():
    r = requests.get(f"{BASE_URL}/api/templates")
    assert r.status_code == 401


def test_workspace_template_access_and_management(alice, bob):
    third_member = register_user("reader")
    workspace = alice.post(f"{BASE_URL}/api/workspaces", json={"name": "Templates team"})
    assert workspace.status_code == 201, workspace.text
    workspace_id = workspace.json()["id"]
    workspace_url = f"{BASE_URL}/api/workspaces/{workspace_id}"
    assert alice.post(f"{workspace_url}/members", json={"email": bob.email}).status_code == 201

    source_id = create_document(bob, "Workspace template source")["id"]
    upload_file(bob, source_id, "main.tex", b"Original content").raise_for_status()
    save_url = f"{BASE_URL}/api/documents/{source_id}/save-as-template"
    body = {"title": "Workspace template", "category": "article", "fileIds": []}
    assert bob.post(save_url, json={**body, "workspaceId": workspace_id, "isPublic": True}).status_code == 400

    saved = bob.post(save_url, json=body)
    assert saved.status_code == 201, saved.text
    template_id = saved.json()["id"]
    url = f"{BASE_URL}/api/templates/{template_id}"
    personal_draft = bob.post(f"{url}/draft")
    assert personal_draft.status_code == 200, personal_draft.text
    draft_id = personal_draft.json()["id"]
    assert alice.get(url).status_code == 404
    moved = bob.patch(url, json={"workspaceId": workspace_id})
    assert moved.status_code == 200, moved.text
    assert moved.json()["workspaceName"] == "Templates team"
    assert moved.json()["canManage"] is True
    assert moved.json()["canChangeScope"] is False
    assert bob.put(f"{url}/draft/{draft_id}").status_code == 204
    assert third_member.get(url).status_code == 404
    assert third_member.post(f"{BASE_URL}/api/documents", json={"templateId": template_id}).status_code == 404

    assert alice.post(f"{workspace_url}/members", json={"email": third_member.email}).status_code == 201
    visible = third_member.get(f"{BASE_URL}/api/templates").json()
    item = next(t for t in visible if t["id"] == template_id)
    assert item["workspaceId"] == workspace_id and item["canManage"] is False
    assert third_member.get(url).status_code == 200
    assert create_document(third_member, template_id=template_id)["id"]
    assert third_member.post(f"{url}/draft").status_code == 403
    assert third_member.patch(url, json={"title": "Blocked"}).status_code == 403
    assert third_member.delete(url).status_code == 403
    assert alice.delete(workspace_url).status_code == 409

    draft_document_url = f"{BASE_URL}/api/documents/{draft_id}"
    assert bob.get(draft_document_url).status_code == 200
    assert alice.delete(f"{workspace_url}/members/{bob.user_id}").status_code == 204
    assert bob.get(url).status_code == 404
    assert bob.post(f"{url}/draft").status_code == 404
    assert bob.get(draft_document_url).status_code == 403
    assert alice.patch(url, json={"title": "Managed by workspace owner"}).status_code == 200

    removed = alice.patch(url, json={"workspaceId": None, "changeWorkspace": True})
    assert removed.status_code == 200, removed.text
    assert removed.json()["workspaceId"] is None and removed.json()["canChangeScope"] is True
    assert third_member.get(url).status_code == 404
    assert alice.delete(url).status_code == 200
    assert bob.get(draft_document_url).status_code == 404


def test_template_draft_publishes_content_and_files_and_rejects_stale_drafts(alice, bob):
    workspace = alice.post(f"{BASE_URL}/api/workspaces", json={"name": "Shared draft team"}).json()
    workspace_id = workspace["id"]
    workspace_url = f"{BASE_URL}/api/workspaces/{workspace_id}"
    assert alice.post(f"{workspace_url}/members", json={"email": bob.email}).status_code == 201

    source = create_document(bob, "Draft source")
    upload_file(bob, source["id"], "main.tex", b"Original content").raise_for_status()
    old_file = upload_file(bob, source["id"], "old.bib", b"Old bibliography")
    old_file.raise_for_status()
    saved = bob.post(f"{BASE_URL}/api/documents/{source['id']}/save-as-template",
                     json={"title": "Shared draft", "category": "article", "workspaceId": workspace_id,
                           "fileIds": [old_file.json()["id"]]})
    assert saved.status_code == 201, saved.text
    template = saved.json()
    url = f"{BASE_URL}/api/templates/{template['id']}"
    draft_url = f"{url}/draft"
    owner_draft = alice.post(draft_url)
    stale_draft = bob.post(draft_url)
    assert owner_draft.status_code == 200, owner_draft.text
    assert stale_draft.status_code == 200, stale_draft.text
    draft_id = owner_draft.json()["id"]
    stale_id = stale_draft.json()["id"]
    assert alice.post(draft_url).json()["id"] == draft_id
    assert not any(item["id"] == draft_id for item in alice.get(f"{BASE_URL}/api/documents").json())

    document_url = f"{BASE_URL}/api/documents/{draft_id}"
    assert alice.get(document_url).json()["templateDraftId"] == template["id"]
    old_id = next(f["id"] for f in list_files(alice, draft_id) if f["filename"] == "old.bib")
    alice.delete(f"{document_url}/files/{old_id}").raise_for_status()
    upload_file(alice, draft_id, "report.tex", b"Updated content").raise_for_status()
    upload_file(alice, draft_id, "logo.png", PNG_HEADER, "image/png").raise_for_status()
    alice.put(document_url, json={"entrypoint": "report.tex"}).raise_for_status()

    assert bob.get(url).json()["content"] == "Original content"
    published = alice.put(f"{draft_url}/{draft_id}")
    assert published.status_code == 204, published.text
    assert bob.put(f"{draft_url}/{stale_id}").status_code == 409
    assert alice.put(f"{draft_url}/{stale_id}").status_code == 404
    assert bob.delete(f"{draft_url}/{stale_id}").status_code == 204
    latest = bob.post(draft_url).json()
    assert latest["id"] != stale_id and latest["entrypoint"] == "report.tex"

    updated = bob.get(url).json()
    assert updated["id"] == template["id"] and updated["slug"] == template["slug"]
    assert updated["content"] == "Updated content"
    assert {f["filename"] for f in updated["files"]} == {"main.tex", "logo.png"}
    copied = create_document(bob, "From updated template", template_id=template["id"])
    assert copied["entrypoint"] == "report.tex" and copied["templateDraftId"] is None
    assert {f["filename"] for f in list_files(bob, copied["id"])} == {"report.tex", "main.tex", "logo.png"}


# ── Template.EntrypointFilename coverage ─────────────────────────────────────
# These verify that the source document's entrypoint (e.g. "report.tex") rides
# along through save-as-template + instantiate, instead of being silently
# rewritten to "main.tex". The NULL-fallback branch in CreateFromTemplateAsync
# (DocumentService.cs:74) is intentionally not tested here — it only fires for
# rows inserted before the column existed, which the test harness can't produce
# without raw SQL access. The fallback is one line and obvious from the diff.


def test_save_as_template_preserves_non_default_entrypoint(alice):
    doc = create_document(alice, "ep-nondefault")
    doc_id = doc["id"]
    upload_file(alice, doc_id, "report.tex",
                b"\\documentclass{report}\\begin{document}R\\end{document}").raise_for_status()
    alice.put(f"{BASE_URL}/api/documents/{doc_id}",
              json={"entrypoint": "report.tex"}).raise_for_status()

    files = list_files(alice, doc_id)
    file_ids = [f["id"] for f in files]
    tmpl = alice.post(f"{BASE_URL}/api/documents/{doc_id}/save-as-template",
                      json={"title": "Report Template", "category": "report",
                            "isPublic": False, "fileIds": file_ids})
    assert tmpl.status_code == 201, tmpl.text

    new_doc = create_document(alice, "from-report", template_id=tmpl.json()["id"])
    detail = alice.get(f"{BASE_URL}/api/documents/{new_doc['id']}").json()
    assert detail["entrypoint"] == "report.tex"

    new_files = sorted(f["filename"] for f in list_files(alice, new_doc["id"]))
    assert "report.tex" in new_files
    # main.tex was a non-entrypoint collab file in the source — carries over too.
    assert "main.tex" in new_files


def test_save_as_template_default_entrypoint_roundtrip(alice):
    doc = create_document(alice, "ep-default")
    doc_id = doc["id"]
    upload_file(alice, doc_id, "main.tex",
                b"\\documentclass{article}\\begin{document}D\\end{document}").raise_for_status()

    tmpl = alice.post(f"{BASE_URL}/api/documents/{doc_id}/save-as-template",
                      json={"title": "Default EP", "category": "article",
                            "isPublic": False, "fileIds": []})
    assert tmpl.status_code == 201, tmpl.text

    new_doc = create_document(alice, "from-default", template_id=tmpl.json()["id"])
    detail = alice.get(f"{BASE_URL}/api/documents/{new_doc['id']}").json()
    assert detail["entrypoint"] == "main.tex"


def test_system_template_instantiates_with_main_tex(alice):
    templates = alice.get(f"{BASE_URL}/api/templates").json()
    system = next((t for t in templates if t.get("isSystem")), None)
    if system is None:
        import pytest
        pytest.skip("no system template seeded")
    new_doc = create_document(alice, "from-system", template_id=system["id"])
    detail = alice.get(f"{BASE_URL}/api/documents/{new_doc['id']}").json()
    assert detail["entrypoint"] == "main.tex"
