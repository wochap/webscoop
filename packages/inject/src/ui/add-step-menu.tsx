import { useRef } from 'react';
import type { StepKind } from '@webscoop/core/page';
import { Icon } from './icons';
import { useClickOutside } from './use-click-outside';

export interface AddStepMenuProps {
  open: boolean;
  onClose: () => void;
  onSelect: (kind: StepKind) => void;
  compact?: boolean;
}

const GROUPS: readonly { label: string; items: readonly { kind: StepKind; label: string; hint: string }[] }[] = [
  {
    label: 'Actions',
    items: [
      { kind: 'click', label: 'click', hint: 'Click element or $var' },
      { kind: 'fill', label: 'fill', hint: 'Type text or {var}' },
      { kind: 'press', label: 'press', hint: 'Press keyboard key' },
      { kind: 'wait', label: 'wait', hint: 'Wait for selector, time, or idle' },
      { kind: 'await-user', label: 'await-user', hint: 'Pause for user input' },
      { kind: 'download', label: 'download', hint: 'Wait for file download' },
      { kind: 'agent', label: 'agent', hint: 'LLM goal step' },
    ],
  },
  {
    label: 'Data',
    items: [{ kind: 'extract', label: 'extract', hint: 'Extract rows into a table' }],
  },
  {
    label: 'Control flow',
    items: [
      { kind: 'each', label: 'each', hint: 'Loop over a list or selector' },
      { kind: 'if', label: 'if', hint: 'Branch on DOM condition' },
      { kind: 'paginate', label: 'paginate', hint: 'Repeat across pages / scroll' },
      { kind: 'call', label: 'call', hint: 'Call a reusable flow' },
    ],
  },
];

/** Grouped `Add step` menu matching artboard `V2` (Actions / Data / Control flow). */
export function AddStepMenu({ open, onClose, onSelect, compact }: AddStepMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  useClickOutside(open, [ref], onClose);
  if (!open) return null;

  return (
    <div
      ref={ref}
      className={`ws-add-step-menu ${compact ? 'ws-add-step-menu-compact' : ''}`}
      role="listbox"
      aria-label="Add step"
      data-ws="add-step-menu"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      {GROUPS.map((group) => (
        <div key={group.label} className="ws-add-step-group" data-ws={`add-step-group-${group.label.toLowerCase().replace(/\s+/g, '-')}`}>
          <div className="ws-add-step-group-label">{group.label}</div>
          {group.items.map((item) => (
            <button
              key={item.kind}
              type="button"
              role="option"
              className="ws-add-step-item"
              data-ws={`add-step-${item.kind}`}
              onClick={() => {
                onSelect(item.kind);
                onClose();
              }}
            >
              <span className="ws-add-step-kind">{item.label}</span>
              <span className="ws-add-step-hint">{item.hint}</span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

export function AddStepTrigger({
  open,
  onToggle,
  onClose,
  onSelect,
  label = 'Add step',
  compact = false,
  testId = 'add-step-btn',
}: {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onSelect: (kind: StepKind) => void;
  label?: string;
  compact?: boolean;
  testId?: string;
}) {
  return (
    <div className="ws-add-step-wrap">
      <button type="button" className={`ws-btn ws-btn-sm ${compact ? 'ws-btn-quiet' : 'ws-btn-outline'}`} onClick={onToggle} data-ws={testId}>
        <Icon name="plus" size={11} />
        {label}
      </button>
      <AddStepMenu open={open} onClose={onClose} onSelect={onSelect} compact={compact} />
    </div>
  );
}
