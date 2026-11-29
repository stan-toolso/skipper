import { useMutation } from '@apollo/client';
import { useCallback, useEffect, useState } from 'react';
import { useDialogs } from '../components/Dialogs';
import { BOARD_LAYOUT, RESET_BOARD_LAYOUT, RESTORE_BOARD_LAYOUT, UPDATE_BOARD_LAYOUT, type BoardLayoutData } from '../graphql/board';
import { usePollingQuery } from '../lib/usePollingQuery';
import { sameLayout, type Layout, type WidgetDef } from './types';

/**
 * Agencement d'une portée des tableaux de bord et son mode « Personnaliser » : l'agencement affiché est le brouillon pendant
 * l'édition, sinon celui du serveur (relu toutes les 30 s : un agent ou un autre membre a pu le changer). Rien n'est
 * enregistré avant « Enregistrer ».
 */
export interface BoardState {
  data: BoardLayoutData | null;
  /** Échec du chargement de l'agencement (sans agencement à afficher, la page le montre au lieu d'attendre indéfiniment). */
  error: string | null;
  layout: Layout | null;
  catalog: WidgetDef[];
  canEdit: boolean;
  editing: boolean;
  dirty: boolean;
  saving: boolean;
  startEdit: () => void;
  cancel: () => void;
  setDraft: (layout: Layout) => void;
  save: (note?: string | null) => Promise<void>;
  reset: () => Promise<void>;
  restore: (version: number) => Promise<void>;
  /** Version vue par la personne la dernière fois (pour signaler un changement fait ailleurs). */
  changedElsewhere: BoardLayoutData | null;
  acknowledge: () => void;
  /** Avertissements du dernier enregistrement (artefact invisible pour l'équipe…). */
  warnings: string[];
  clearWarnings: () => void;
}

const EMPTY: WidgetDef[] = [];

/** `fallback` : agencement affiché, non modifiable, quand il n'y a pas de portée (ex. pilotage de tous les projets). */
export function useBoard(scope: string | null, fallback: Layout | null = null): BoardState {
  const { showError, confirm } = useDialogs();
  const { data, error } = usePollingQuery<{ boardLayout: BoardLayoutData }>(BOARD_LAYOUT, { variables: { scope: scope ?? '' }, skip: !scope, pollInterval: 30_000, fetchPolicy: 'cache-and-network' });
  const current = data?.boardLayout ?? null;
  const [draft, setDraftState] = useState<Layout | null>(null);
  const [editing, setEditing] = useState(false);
  const [seenVersion, setSeenVersion] = useState<number | null>(null);
  const [changedElsewhere, setChangedElsewhere] = useState<BoardLayoutData | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  // Le type BoardLayout n'a pas d'identifiant : Apollo ne fusionne pas le résultat d'une mutation avec la query, on la relit.
  const refetch = { refetchQueries: ['BoardLayout'], awaitRefetchQueries: true };
  const [update, { loading: saving }] = useMutation<{ updateBoardLayout: BoardLayoutData }>(UPDATE_BOARD_LAYOUT, refetch);
  const [resetMutation] = useMutation<{ resetBoardLayout: BoardLayoutData }>(RESET_BOARD_LAYOUT, refetch);
  const [restoreMutation] = useMutation<{ restoreBoardLayout: BoardLayoutData }>(RESTORE_BOARD_LAYOUT, refetch);

  // Changement fait ailleurs (agent, autre membre) pendant qu'on regarde : signalé, pas imposé en cours d'édition.
  useEffect(() => {
    if (!current) return;
    if (seenVersion === null) {
      setSeenVersion(current.version);
      return;
    }
    if (current.version !== seenVersion) {
      setSeenVersion(current.version);
      if (current.updatedBy) setChangedElsewhere(current);
    }
  }, [current, seenVersion]);
  useEffect(() => {
    setSeenVersion(null);
    setChangedElsewhere(null);
    setEditing(false);
    setDraftState(null);
  }, [scope]);

  const startEdit = useCallback(() => {
    if (!current) return;
    setDraftState(current.layout);
    setEditing(true);
    setChangedElsewhere(null);
  }, [current]);
  const cancel = useCallback(() => {
    setEditing(false);
    setDraftState(null);
  }, []);
  const save = useCallback(
    async (note?: string | null) => {
      if (!scope || !draft) return;
      try {
        const res = await update({ variables: { scope, layout: draft, note: note ?? null } });
        const saved = res.data?.updateBoardLayout;
        if (saved) {
          setSeenVersion(saved.version);
          setWarnings(saved.warnings ?? []);
        }
        setEditing(false);
        setDraftState(null);
      } catch (err) {
        await showError(err);
      }
    },
    [scope, draft, update, showError],
  );
  const reset = useCallback(async () => {
    if (!scope) return;
    if (!(await confirm({ title: 'Réinitialiser le tableau de bord', message: 'Revenir à l’agencement par défaut de Skipper ? Les versions précédentes restent dans l’historique.', confirmLabel: 'Réinitialiser' }))) return;
    try {
      const res = await resetMutation({ variables: { scope } });
      const saved = res.data?.resetBoardLayout;
      if (saved) setSeenVersion(saved.version);
      setEditing(false);
      setDraftState(null);
    } catch (err) {
      await showError(err);
    }
  }, [scope, confirm, resetMutation, showError]);
  const restore = useCallback(
    async (version: number) => {
      if (!scope) return;
      try {
        const res = await restoreMutation({ variables: { scope, version } });
        const saved = res.data?.restoreBoardLayout;
        if (saved) setSeenVersion(saved.version);
        setEditing(false);
        setDraftState(null);
      } catch (err) {
        await showError(err);
      }
    },
    [scope, restoreMutation, showError],
  );

  return {
    data: current,
    error: error?.message ?? null,
    layout: editing && draft ? draft : current?.layout ?? (scope ? null : fallback),
    catalog: current?.catalog ?? EMPTY,
    canEdit: Boolean(current?.canEdit),
    editing,
    dirty: Boolean(editing && draft && current && !sameLayout(draft, current.layout)),
    saving,
    startEdit,
    cancel,
    setDraft: setDraftState,
    save,
    reset,
    restore,
    changedElsewhere,
    acknowledge: () => setChangedElsewhere(null),
    warnings,
    clearWarnings: () => setWarnings([]),
  };
}
