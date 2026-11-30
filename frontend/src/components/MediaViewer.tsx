import { useCallback, useEffect } from 'react';
import { Modal } from 'react-bootstrap';
import { formatSize, isImageType, type AttachmentRef } from '../lib/attachments';
import './media-viewer.css';

/** Genre d'affichage d'un fichier joint dans la visionneuse, ou null s'il ne s'y affiche pas (téléchargement). */
export function mediaKind(mediaType: string): 'image' | 'video' | 'audio' | 'pdf' | null {
  if (isImageType(mediaType) || mediaType === 'image/svg+xml' || mediaType === 'image/avif') return 'image';
  if (mediaType.startsWith('video/')) return 'video';
  if (mediaType.startsWith('audio/')) return 'audio';
  if (mediaType === 'application/pdf') return 'pdf';
  return null;
}

export interface MediaItem extends AttachmentRef {
  url: string;
}

/**
 * Visionneuse des fichiers joints (images, vidéos, sons, PDF) dans une modale de l'application, plutôt que dans un
 * nouvel onglet. `items` liste les fichiers affichables du message ou de la tâche ; flèches (boutons et clavier)
 * pour passer de l'un à l'autre, liens pour l'ouvrir à part ou le télécharger.
 */
export default function MediaViewer({ items, index, onIndex, onClose }: { items: MediaItem[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const item = items[index];
  const many = items.length > 1;
  const go = useCallback((delta: number) => onIndex((index + delta + items.length) % items.length), [index, items.length, onIndex]);
  useEffect(() => {
    if (!many) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, many]);
  if (!item) return null;
  const kind = mediaKind(item.mediaType);
  return (
    <Modal show onHide={onClose} centered size="xl" fullscreen="md-down" className="media-viewer" backdropClassName="media-viewer-backdrop">
      <div className="mv-head">
        <span className="mv-name" title={item.name}>
          {item.name}
        </span>
        <span className="mv-meta">
          {formatSize(item.size)}
          {many && ` · ${index + 1}/${items.length}`}
        </span>
        <a className="mv-btn" href={item.url} target="_blank" rel="noreferrer" title="Ouvrir dans un nouvel onglet" aria-label="Ouvrir dans un nouvel onglet">
          <i className="bi bi-box-arrow-up-right" />
        </a>
        <a className="mv-btn" href={item.url} download={item.name} title="Télécharger" aria-label="Télécharger">
          <i className="bi bi-download" />
        </a>
        <button type="button" className="mv-btn" onClick={onClose} title="Fermer" aria-label="Fermer">
          <i className="bi bi-x-lg" />
        </button>
      </div>
      <div className={`mv-stage mv-${kind ?? 'file'}`} onClick={(e) => e.target === e.currentTarget && onClose()}>
        {kind === 'image' && <img key={item.id} src={item.url} alt={item.name} />}
        {kind === 'video' && <video key={item.id} src={item.url} controls autoPlay playsInline />}
        {kind === 'audio' && <audio key={item.id} src={item.url} controls autoPlay />}
        {kind === 'pdf' && <iframe key={item.id} src={item.url} title={item.name} />}
        {many && (
          <>
            <button type="button" className="mv-nav mv-prev" onClick={() => go(-1)} title="Précédent" aria-label="Précédent">
              <i className="bi bi-chevron-left" />
            </button>
            <button type="button" className="mv-nav mv-next" onClick={() => go(1)} title="Suivant" aria-label="Suivant">
              <i className="bi bi-chevron-right" />
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}
