export default function TypingIndicator() {
  return (
    <div className="ai-msg-row ai-msg-row--assistant" role="status" aria-live="polite">
      <div className="ai-typing-bubble">
        <div className="ai-typing-dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <span>Meridian AI Assistant is thinking...</span>
      </div>
    </div>
  );
}
