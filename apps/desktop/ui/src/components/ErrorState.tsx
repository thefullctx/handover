interface Props {
  message: string;
  onRetry: () => void;
  onClose: () => void;
}

export default function ErrorState({ message, onRetry, onClose }: Props) {
  return (
    <div className="status-body" data-testid="error-state">
      <h2>Something went wrong</h2>
      <p className="error-text">{message}</p>
      <div className="status-actions">
        <button type="button" className="btn primary" onClick={onRetry}>
          Try again
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
