import { useState } from 'react';
import { formatSize, isImageType, taskAttachmentUrl, type AttachmentRef } from '../lib/attachments';
import MediaViewer, { mediaKind, type MediaItem } from './MediaViewer';

/**
 * Fichiers joints à une tâche ou à un commentaire (ou, avec `urlFor`, à un message d'un canal) : vignette pour les
 * images ; les médias (images, vidéos, sons, PDF) s'ouvrent dans la visionneuse de l'application (MediaViewer),
 * le reste se télécharge. Avec `onToggleRemove`, chaque fichier peut être marqué à retirer
 * (édition) ; `removed` liste ceux qui le sont.
 */
export default function TaskAttachments({ taskId, urlFor, attachments, removed = [], onToggleRemove }: { taskId?: string; urlFor?: (attachmentId: string) => string; attachments: AttachmentRef[]; removed?: string[]; onToggleRemove?: (id: string) => void }) {
  const [viewing, setViewing] = useState<number | null>(null);
  if (!attachments.length) return null;
  const urlOf = (id: string) => (urlFor ? urlFor(id) : taskAttachmentUrl(taskId ?? '', id));
  const media: MediaItem[] = attachments.filter((a) => mediaKind(a.mediaType) && !removed.includes(a.id)).map((a) => ({ ...a, url: urlOf(a.id) }));
  return (
    <div className="cc-attachments task-attachments">
      {attachments.map((a) => {
        const url = urlOf(a.id);
        const gone = removed.includes(a.id);
        const mediaIndex = media.findIndex((m) => m.id === a.id);
        return (
          <span key={a.id} className={`cc-chip${gone ? ' opacity-50 text-decoration-line-through' : ''}`} title={`${a.name} · ${a.mediaType} · ${formatSize(a.size)}`}>
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="d-inline-flex align-items-center gap-1 text-reset text-decoration-none"
              onClick={(e) => {
                // Clic simple : la visionneuse ; Ctrl/Cmd/Maj ou clic du milieu gardent l'ouverture à part.
                if (mediaIndex < 0 || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                setViewing(mediaIndex);
              }}
            >
              {isImageType(a.mediaType) ? <img src={url} alt="" loading="lazy" /> : <i className="bi bi-file-earmark" />}
              <span className="cc-chip-name">{a.name}</span>
              <span className="cc-chip-size">{formatSize(a.size)}</span>
            </a>
            {onToggleRemove && (
              <button type="button" aria-label={gone ? `Garder ${a.name}` : `Retirer ${a.name}`} title={gone ? 'Garder' : 'Retirer'} onClick={() => onToggleRemove(a.id)}>
                <i className={`bi ${gone ? 'bi-arrow-counterclockwise' : 'bi-x'}`} />
              </button>
            )}
          </span>
        );
      })}
      {viewing !== null && media.length > 0 && <MediaViewer items={media} index={Math.min(viewing, media.length - 1)} onIndex={setViewing} onClose={() => setViewing(null)} />}
    </div>
  );
}
