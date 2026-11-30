import { useState } from 'react';
import { Alert, Button, Col, Row } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { timeAgo } from '../lib/humanize';
import { AddBlockModal, BlockSettingsModal, HistoryModal } from './BoardEditor';
import { WIDGETS, type BoardContext } from './registry';
import { ArtifactWidget } from './widgets/artifact';
import { REGIONS, REGION_LABELS, addBlock, blocksOf, moveBlock, patchBlock, removeBlock, setBlockRegion, type Block, type Layout, type Region, type WidgetDef } from './types';
import type { BoardState } from './useBoard';
import './board.css';

/**
 * Rend un agencement : la rangée de tuiles, les deux colonnes, puis les blocs en pleine largeur. En mode
 * « Personnaliser », chaque bloc porte une barre (titre, région, monter / descendre, réglages, retirer), chaque région
 * une zone « Ajouter un bloc », et une barre d'édition flotte en haut (réinitialiser, historique, annuler, enregistrer).
 */
export default function BoardView({ board, ctx, scopeLabel, columns = [7, 5] }: { board: BoardState; ctx: BoardContext; scopeLabel: string; columns?: [number, number] }) {
  const { layout, editing, catalog } = board;
  const [adding, setAdding] = useState<Region | null>(null);
  const [settings, setSettings] = useState<Block | null>(null);
  const [history, setHistory] = useState(false);
  if (!layout) return null;
  const warnings = board.warnings;
  const change = (next: Layout) => board.setDraft(next);
  const defs = new Map(catalog.map((w) => [w.key, w]));

  const renderBlock = (block: Block) => {
    const entry = block.kind === 'builtin' ? WIDGETS[block.widget] : null;
    const available = block.kind === 'builtin' ? (entry ? !entry.available || entry.available(ctx) : false) : true;
    if (!editing && !available) return null;
    let body: React.ReactNode;
    if (block.kind === 'artifact') body = <ArtifactWidget block={block} info={board.data?.artifacts.find((a) => a.id === block.artifact)} ctx={ctx} scope={board.data?.scope ?? ''} />;
    else if (!entry) body = <div className="ck-unknown">Bloc « {block.widget} » inconnu de cette version de l’interface (rechargez la page).</div>;
    else if (!available) body = <div className="ck-unavailable">{defs.get(block.widget)?.label ?? block.widget} : rien à montrer ici pour vous (masqué hors édition).</div>;
    else {
      const Widget = entry.component;
      body = <Widget block={block} params={block.params ?? {}} ctx={ctx} />;
    }
    if (!editing) return <div key={block.id} className="ck-block-view">{body}</div>;
    const def = block.kind === 'builtin' ? defs.get(block.widget) : null;
    const regions = def ? def.regions : [...REGIONS];
    const same = blocksOf(layout, block.region);
    const i = same.indexOf(block);
    const name = block.title || def?.label || (block.kind === 'artifact' ? 'Artefact' : block.widget);
    return (
      <div key={block.id} className={`ck-block${available ? '' : ' unavailable'}`}>
        <div className="ck-toolbar">
          <span className="ck-name" title={block.kind === 'builtin' ? block.widget : block.artifact}><b>{name}</b></span>
          {regions.length > 1 && (
            <select value={block.region} title="Région" onChange={(e) => change(setBlockRegion(layout, block.id, e.target.value as Region))}>
              {regions.map((r) => (
                <option key={r} value={r}>{REGION_LABELS[r]}</option>
              ))}
            </select>
          )}
          <button type="button" title="Monter" disabled={i <= 0} onClick={() => change(moveBlock(layout, block.id, -1))}><i className="bi bi-arrow-up" /></button>
          <button type="button" title="Descendre" disabled={i >= same.length - 1} onClick={() => change(moveBlock(layout, block.id, 1))}><i className="bi bi-arrow-down" /></button>
          <button type="button" title="Titre et paramètres" onClick={() => setSettings(block)}><i className="bi bi-gear" /></button>
          <button type="button" className="danger" title="Retirer" onClick={() => change(removeBlock(layout, block.id))}><i className="bi bi-x-lg" /></button>
        </div>
        {body}
      </div>
    );
  };

  const region = (r: Region) => {
    const blocks = blocksOf(layout, r).map(renderBlock).filter(Boolean);
    if (!editing) return blocks;
    return (
      <>
        {blocks}
        <button type="button" className="ck-add" onClick={() => setAdding(r)} title={`Ajouter un bloc dans ${REGION_LABELS[r].toLowerCase()}`}>
          <i className="bi bi-plus-lg" /> Ajouter
        </button>
      </>
    );
  };

  const tiles = blocksOf(layout, 'tiles');
  const main = blocksOf(layout, 'main');
  const side = blocksOf(layout, 'side');
  const full = blocksOf(layout, 'full');
  const showMain = editing || main.length > 0;
  const showSide = editing || side.length > 0;
  const mainWidth = showSide ? columns[0] : 12;
  const sideWidth = showMain ? columns[1] : 12;

  return (
    <div className={editing ? 'ck-editing' : undefined}>
      {editing && (
        <div className="ck-bar">
          <span className="ck-bar-title"><i className="bi bi-sliders me-1" />Personnaliser {scopeLabel}</span>
          <span className="ck-bar-hint d-none d-md-inline">Ordonnez, déplacez, réglez ou retirez les blocs ; ajoutez-en depuis chaque région.</span>
          <div className="ms-auto d-flex gap-2 flex-wrap">
            <Button size="sm" variant="outline-secondary" onClick={() => setHistory(true)} title="Versions précédentes de cet agencement">
              <i className="bi bi-clock-history me-1" />Historique
            </Button>
            <Button size="sm" variant="outline-secondary" onClick={() => void board.reset()} disabled={board.data?.isDefault && !board.dirty} title="Revenir à l’agencement par défaut de Skipper">
              Réinitialiser
            </Button>
            <Button size="sm" variant="outline-secondary" onClick={board.cancel}>Annuler</Button>
            <Button size="sm" variant="primary" disabled={!board.dirty || board.saving} onClick={() => void board.save()}>
              <i className="bi bi-check-lg me-1" />Enregistrer
            </Button>
          </div>
        </div>
      )}
      {warnings.length > 0 && (
        <Alert variant="warning" className="py-2 small" dismissible onClose={board.clearWarnings}>
          {warnings.map((w) => (
            <div key={w}>{w}</div>
          ))}
        </Alert>
      )}
      {!editing && board.changedElsewhere && (
        <div className="ck-updated">
          <i className="bi bi-info-circle" />
          <span>
            Tableau de bord mis à jour {board.changedElsewhere.updatedAt ? timeAgo(board.changedElsewhere.updatedAt) : ''} par {board.changedElsewhere.updatedBy?.name ?? 'quelqu’un'}
            {board.changedElsewhere.updatedBy?.id && <> (<Link to={`/projects/${board.changedElsewhere.projectId ?? ''}/audit`}>journal</Link>)</>}.
          </span>
          <button type="button" className="btn btn-link btn-sm p-0" onClick={() => setHistory(true)}>Voir les changements</button>
          <button type="button" className="btn btn-link btn-sm p-0 text-secondary" onClick={board.acknowledge}>Fermer</button>
        </div>
      )}

      {(tiles.length > 0 || editing) && (
        <div className="ck-region-tiles mb-4">
          {editing && <div className="ck-region-label">{REGION_LABELS.tiles}</div>}
          <div className="dash-tiles ck-tiles">{region('tiles')}</div>
        </div>
      )}
      {(showMain || showSide) && (
        <Row className="g-4">
          {showMain && (
            <Col lg={mainWidth}>
              {editing && <div className="ck-region-label">{REGION_LABELS.main}</div>}
              {region('main')}
            </Col>
          )}
          {showSide && (
            <Col lg={sideWidth}>
              {editing && <div className="ck-region-label">{REGION_LABELS.side}</div>}
              {region('side')}
            </Col>
          )}
        </Row>
      )}
      {(full.length > 0 || editing) && (
        <div className="ck-region-full">
          {editing && <div className="ck-region-label mt-3">{REGION_LABELS.full}</div>}
          {region('full')}
        </div>
      )}

      {adding && (
        <AddBlockModal
          region={adding}
          catalog={catalog}
          layout={layout}
          ctx={ctx}
          scope={board.data?.scope ?? ''}
          onClose={() => setAdding(null)}
          onAdd={(block) => {
            change(addBlock(layout, block));
            setAdding(null);
          }}
        />
      )}
      {settings && (
        <BlockSettingsModal
          block={settings}
          def={settings.kind === 'builtin' ? (defs.get(settings.widget) ?? null) : null}
          onClose={() => setSettings(null)}
          onSave={(patch) => {
            change(patchBlock(layout, settings.id, patch));
            setSettings(null);
          }}
        />
      )}
      {history && board.data && <HistoryModal scope={board.data.scope} canEdit={board.canEdit} onRestore={(v) => void board.restore(v).then(() => setHistory(false))} onClose={() => setHistory(false)} />}
    </div>
  );
}

/** Bouton « Personnaliser » des en-têtes de page. */
export function CustomizeButton({ board, size = 'sm' }: { board: BoardState; size?: 'sm' }) {
  if (!board.canEdit || !board.data) return null;
  if (board.editing) return null;
  return (
    <Button size={size} variant="outline-secondary" onClick={board.startEdit} title="Choisir, ordonner et régler les blocs de ce tableau de bord">
      <i className="bi bi-sliders me-1" /> Personnaliser
    </Button>
  );
}

export type { WidgetDef };
