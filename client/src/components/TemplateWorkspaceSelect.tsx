import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { workspaceListOptions } from '@/lib/workspaces';

type TemplateWorkspaceSelectProps = {
  account: string | undefined;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
};

export function TemplateWorkspaceSelect({ account, value, onChange, disabled }: TemplateWorkspaceSelectProps) {
  const workspaces = useQuery(workspaceListOptions(account));

  return (
    <label className="block space-y-1.5">
      <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Workspace</span>
      <select
        className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
        value={value}
        onChange={event => onChange(event.target.value)}
        disabled={disabled || !workspaces.isSuccess}
      >
        <option value="">Personal</option>
        {value && !workspaces.data?.some(workspace => workspace.id === value) && <option value={value}>Current workspace</option>}
        {workspaces.data?.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
      </select>
      {workspaces.isError && <span role="alert" className="block text-sm text-destructive">Could not load workspaces.</span>}
    </label>
  );
}
