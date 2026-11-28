import { Send } from 'lucide-react';

export default function ChatInput({ value, onChange, onSubmit, disabled }) {
  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!disabled && value.trim()) {
        onSubmit(e);
      }
    }
  };

  const remaining = 2000 - value.length;

  return (
    <div className="ai-composer-wrap">
      <form className="ai-composer-form" onSubmit={onSubmit}>
        <div className="ai-composer-input-box">
          <textarea
            className="form-control ai-composer-textarea"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask Meridian AI Assistant a question..."
            maxLength={2000}
            rows={2}
            disabled={disabled}
            aria-label="Message Meridian AI Assistant"
          />
          <div className="ai-composer-hint">
            <span>Press Enter to send · Shift + Enter for new line</span>
            {value.length > 1500 && (
              <span className="tabular-nums">{remaining} characters remaining</span>
            )}
          </div>
        </div>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={disabled || !value.trim()}
        >
          <Send size={15} />
          {disabled ? 'Sending...' : 'Send'}
        </button>
      </form>
    </div>
  );
}
