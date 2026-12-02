import type { Draft } from '@webscoop/core/page';
import { useActions, useSnapshot } from './context';
import { FlowsSection } from './flows';
import { Icon } from './icons';
import { NetworkPicker } from './captures';
import { Kbd } from './shell';
import { TargetPickPanel, targetBack } from './target-editor';
import { Tooltip } from './tooltip';

/** The rail of a main window that does not own the panel: pressing it takes the panel back. */
export function PanelRail() {
  const actions = useActions();
  return (
    <Tooltip content="The panel is active in another window. Click to use it here.">
      <button type="button" className="ws-rail" onClick={() => void actions.send({ kind: 'window.activity' })} data-ws="panel-rail">
        <span className="ws-logo">
          w<b>s</b>
        </span>
        <span className="ws-rail-text">Panel active in another window</span>
      </button>
    </Tooltip>
  );
}

/** The strip of a popup that does not own the panel: pressing it takes the panel. */
export function PanelStrip() {
  const actions = useActions();
  return (
    <button type="button" className="ws-strip-bar" onClick={() => void actions.send({ kind: 'window.activity' })} data-ws="panel-strip">
      <span className="ws-logo">
        web<b>scoop</b>
      </span>
      <span className="ws-strip-dot" />
      <span className="ws-meta ws-spacer">Panel is active in the main window.</span>
      <span className="ws-strip-action">Use it here</span>
    </button>
  );
}

/** The compact bar of an owner window narrower than 640 pixels, and its sheet with the Flows section and the Pick and Browse controls. */
export function CompactBar({ draft }: { draft: Draft }) {
  const { ui, host } = useSnapshot();
  const actions = useActions();
  // A target edit's pick opens the sheet on its details.
  const edit = host?.targetEdit && host.targetEdit.phase !== 'typing' ? host.targetEdit : null;
  const network = ui.sheet === 'network' && edit === null;
  const sheet = ui.sheet === true || edit !== null;
  const flow = draft.activeFlow !== null ? draft.flows[draft.activeFlow] : undefined;
  return (
    <>
      <div className="ws-bar" data-ws="panel-bar">
        <span className="ws-logo">
          web<b>scoop</b>
        </span>
        <span className="ws-active-dot ws-active-dot-on" />
        <span className="ws-meta ws-ellipsis ws-spacer">
          {flow ? (
            <>
              into <span className="ws-mono-sm">{flow.name}</span> · {flow.steps.length} step{flow.steps.length === 1 ? '' : 's'}
            </>
          ) : (
            'no flow yet'
          )}
        </span>
        <Tooltip content="Pick element" kbd="P">
          <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" aria-label="Pick element" onClick={actions.startPicking} data-ws="bar-pick">
            <Icon name="crosshair-simple" size={12} />
          </button>
        </Tooltip>
        <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" aria-expanded={network} onClick={() => actions.setUi({ sheet: network ? false : 'network' })} data-ws="bar-network">
          Pick from network
        </button>
        <button type="button" className="ws-btn ws-btn-sm" aria-expanded={sheet} onClick={() => actions.setUi({ sheet: sheet ? false : true })} data-ws="bar-panel">
          <Icon name={sheet ? 'caret-down' : 'caret-right'} size={10} />
          {sheet ? 'Less' : 'Panel'}
        </button>
      </div>
      {network && (
        <div className="ws-sheet" data-ws="network-sheet">
          <div className="ws-sheet-body">
            <NetworkPicker compact onClose={() => actions.setUi({ sheet: false })} onPick={(entry) => (actions.setUi({ sheet: false }), void actions.send({ kind: 'capture.pick', id: entry.id }))} />
          </div>
        </div>
      )}
      {sheet && (
        <div className="ws-sheet" data-ws="panel-sheet">
          <div className="ws-sheet-body">
            {edit && host && <TargetPickPanel edit={edit} trail={ui.trail} onBack={() => targetBack(edit, host, actions)} />}
            <FlowsSection draft={draft} collapsed={false} onCollapse={() => {}} />
          </div>
          <div className="ws-sheet-foot">
            <button type="button" className="ws-btn ws-btn-sm" onClick={ui.picking ? actions.cancelPicking : actions.startPicking} data-ws="sheet-pick">
              <Icon name="crosshair-simple" size={11} />
              Pick <Kbd>P</Kbd>
            </button>
            <button type="button" className="ws-btn ws-btn-sm" aria-pressed={ui.browsing} onClick={ui.browsing ? actions.stopBrowsing : actions.startBrowsing} data-ws="sheet-browse">
              Browse <Kbd>B</Kbd>
            </button>
            <span className="ws-spacer" />
            <span className="ws-meta">Recipe, sequence, tables in main</span>
            <Kbd>Esc</Kbd>
          </div>
        </div>
      )}
    </>
  );
}
