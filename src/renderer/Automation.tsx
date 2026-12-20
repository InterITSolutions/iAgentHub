import { useState } from 'react';
import type { Prefs } from '../shared/types';
import { Modal } from './Modals';
import { WorkflowsPanel } from './Workflows';
import { SchedulesPanel } from './Extras';

export type AutomationTab = 'workflows' | 'schedules';

/** Workflows and scheduled tasks: what runs by itself, on a page of its own (it used to be in Settings). */
export function AutomationModal({
  tab,
  prefs,
  onRemote,
  onClose,
}: {
  tab?: AutomationTab;
  prefs: Prefs;
  onRemote: (peerId: string, id: string) => void;
  onClose: () => void;
}) {
  const [t, setT] = useState<AutomationTab>(tab ?? 'workflows');
  const tabs: { id: AutomationTab; label: string }[] = [
    { id: 'workflows', label: 'Workflows' },
    { id: 'schedules', label: 'Scheduled tasks' },
  ];
  return (
    <Modal title="Workflows and scheduled tasks" onClose={onClose} wide className="settings-modal auto-modal">
      <div className="page-tabs" role="tablist" aria-label="Workflows and scheduled tasks">
        {tabs.map((x) => (
          <button key={x.id} role="tab" aria-selected={t === x.id} className={t === x.id ? 'on' : ''} onClick={() => setT(x.id)}>
            {x.label}
          </button>
        ))}
      </div>
      <div className="set-body auto-body" role="tabpanel">
        {t === 'workflows' ? <WorkflowsPanel onRemote={onRemote} agent={prefs.defaultAgent ?? 'claude'} onClose={onClose} /> : <SchedulesPanel prefs={prefs} />}
      </div>
    </Modal>
  );
}
