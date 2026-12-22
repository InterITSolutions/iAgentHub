export interface WorkflowTriggers {
  limit: number;
  webhook: boolean;
  alarm: {
    on: boolean;
    connection: string;
    severity: 'warning' | 'critical';
    filter: string;
    minutes: number;
    separate: boolean;
  };
}

export const defaultTriggers: WorkflowTriggers = {
  limit: 6, webhook: false,
  alarm: { on: false, connection: '', severity: 'warning', filter: '', minutes: 2, separate: false },
};

export interface WebhookSettings {
  on: boolean;
  bind: 'local' | 'tailscale' | 'all';
  port: number;
}

export const defaultWebhooks: WebhookSettings = { on: false, bind: 'local', port: 47830 };

export interface WebhookState {
  settings: WebhookSettings;
  address?: string;
  error?: string;
  calls: { at: number; workflow: string; address: string; status: number }[];
}

export interface TriggerView {
  config: WorkflowTriggers;
  hasSecret: boolean;
  secret?: string;
  address?: string;
  error?: string;
}

export interface TriggerApi {
  workflowTriggers(id: string): Promise<TriggerView>;
  saveWorkflowTriggers(id: string, revision: string, config: WorkflowTriggers, rotate?: boolean): Promise<TriggerView>;
  webhooks(): Promise<WebhookState>;
  saveWebhooks(settings: WebhookSettings): Promise<WebhookState>;
}
