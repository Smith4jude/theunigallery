export default function SessionError({ message, onRetry }) {
  return (
    <div className="uni-session-error">
      <p role="alert">{message}</p>
      <button className="pill-button" type="button" onClick={onRetry}>
        TRY AGAIN
      </button>
    </div>
  )
}
