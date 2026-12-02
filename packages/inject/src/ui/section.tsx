import type { ReactNode } from 'react';
import { Icon } from './icons';

/**
 * One panel section: a header with the title, a count when it lists things,
 * and its actions on the right, above the content. A collapsible section has
 * a chevron and shows its one-line summary instead of its content when
 * collapsed. Sections are separated by a divider that fades at its ends.
 */
export function Section({
  id,
  title,
  count,
  countDetail,
  countStyle = 'pill',
  actions,
  collapsible = false,
  collapsed = false,
  onCollapse,
  summary,
  belowHeader,
  className,
  children,
}: {
  /** Used for the `data-ws` hook, `section-<id>`. */
  id: string;
  title: string;
  count?: number | null;
  /** Quiet note next to a plain count, such as "on this page". */
  countDetail?: string;
  countStyle?: 'pill' | 'plain';
  actions?: ReactNode;
  collapsible?: boolean;
  collapsed?: boolean;
  onCollapse?: (collapsed: boolean) => void;
  /** The one-line summary shown while collapsed. */
  summary?: ReactNode;
  /** Content rendered immediately under the section header, even when collapsed. */
  belowHeader?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const shut = collapsible && collapsed;
  const head = (
    <>
      <span className="ws-section-title">{title}</span>
      {count !== undefined && count !== null && (
        <span className={countStyle === 'plain' ? 'ws-section-count-plain' : 'ws-section-count'} data-ws="section-count">
          {count}
        </span>
      )}
      {countDetail && <span className="ws-section-detail">{countDetail}</span>}
    </>
  );
  return (
    <section className={`ws-section${className ? ` ${className}` : ''}`} data-ws={`section-${id}`} data-collapsed={shut || undefined}>
      <div className="ws-section-head">
        {collapsible ? (
          <button
            type="button"
            className="ws-section-toggle"
            aria-expanded={!shut}
            aria-label={`${shut ? 'Expand' : 'Collapse'} ${title}`}
            onClick={() => onCollapse?.(!shut)}
            data-ws="section-toggle"
          >
            <Icon name={shut ? 'caret-right' : 'caret-down'} size={10} />
            {head}
          </button>
        ) : (
          head
        )}
        {shut && summary !== undefined && (
          <span className="ws-section-summary" data-ws="section-summary">
            {summary}
          </span>
        )}
        {actions && <span className="ws-section-actions">{actions}</span>}
      </div>
      {belowHeader}
      {!shut && children}
    </section>
  );
}
