import React, { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { getApiErrorMessage } from '@/utils/apiError';

export type WorkspaceAction = {
  title: string;
  submitLabel: string;
  description?: string;
  destructive?: boolean;
  input?: { label: string; initialValue?: string; type?: 'text' | 'email'; maxLength: number };
  select?: { label: string; initialValue: string; options: { value: string; label: string }[] };
  run: (value: string) => Promise<unknown>;
};

export function WorkspaceActionDialog({ action, close }: { action: WorkspaceAction; close: () => void }) {
  const [value, setValue] = useState(action.input?.initialValue ?? action.select?.initialValue ?? '');
  const mutation = useMutation({ mutationFn: action.run, onSuccess: close });

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !mutation.isPending) close(); }}>
      <DialogContent showCloseButton={!mutation.isPending}>
        <DialogHeader>
          <DialogTitle>{action.title}</DialogTitle>
          <DialogDescription className={action.description ? undefined : 'sr-only'}>
            {action.description ?? action.title}
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(event) => {
          event.preventDefault();
          const submittedValue = value.trim();
          if (!mutation.isPending && (!action.input || submittedValue)) mutation.mutate(submittedValue);
        }}>
          {action.input && (
            <label className="grid gap-1.5 text-sm font-medium">
              {action.input.label}
              <Input required type={action.input.type ?? 'text'} value={value}
                maxLength={action.input.maxLength} disabled={mutation.isPending}
                onChange={(event) => setValue(event.target.value)} />
            </label>
          )}
          {action.select && (
            <label className="grid gap-1.5 text-sm font-medium">
              {action.select.label}
              <select className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                value={value} disabled={mutation.isPending} onChange={(event) => setValue(event.target.value)}>
                {action.select.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
          )}
          {mutation.isError && (
            <p role="alert" className="text-sm text-destructive">
              {getApiErrorMessage(mutation.error) ?? 'The change could not be saved.'}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={mutation.isPending} onClick={close}>Cancel</Button>
            <Button type="submit" variant={action.destructive ? 'destructive' : 'default'}
              disabled={mutation.isPending || Boolean(action.input && !value.trim())}>
              {mutation.isPending ? 'Saving…' : action.submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
