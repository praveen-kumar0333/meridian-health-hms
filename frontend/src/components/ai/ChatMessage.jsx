import VoiceControls from './VoiceControls.jsx';
import { formatDateTime } from '../../utils/formatters.js';

function renderInlineBold(text, keyPrefix) {
  const parts = String(text || '').split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={`${keyPrefix}-b-${idx}`}>{part.slice(2, -2)}</strong>;
    }
    return <span key={`${keyPrefix}-t-${idx}`}>{part}</span>;
  });
}

function SafeStructuredText({ content }) {
  const lines = String(content || '').split('\n');
  const blocks = [];
  let currentList = [];

  const flushList = () => {
    if (currentList.length > 0) {
      blocks.push({ type: 'list', items: currentList });
      currentList = [];
    }
  };

  lines.forEach((rawLine) => {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      return;
    }
    if (/^[-*•]\s+/.test(line)) {
      currentList.push(line.replace(/^[-*•]\s+/, ''));
    } else if (/^\d+\.\s+/.test(line)) {
      currentList.push(line.replace(/^\d+\.\s+/, ''));
    } else {
      flushList();
      blocks.push({ type: 'paragraph', text: line.replace(/^#{1,6}\s+/, '') });
    }
  });
  flushList();

  return (
    <div className="ai-msg-content">
      {blocks.map((block, idx) =>
        block.type === 'list' ? (
          <ul key={idx}>
            {block.items.map((item, liIdx) => (
              <li key={liIdx}>{renderInlineBold(item, `${idx}-${liIdx}`)}</li>
            ))}
          </ul>
        ) : (
          <p key={idx}>{renderInlineBold(block.text, `p-${idx}`)}</p>
        )
      )}
    </div>
  );
}

export default function ChatMessage({ message }) {
  const isUser = message?.sender === 'user';

  return (
    <div className={`ai-msg-row ${isUser ? 'ai-msg-row--user' : 'ai-msg-row--assistant'}`}>
      <div className={`ai-msg-bubble ${isUser ? 'ai-msg-bubble--user' : 'ai-msg-bubble--assistant'}`}>
        {isUser ? (
          <div style={{ whiteSpace: 'pre-wrap' }}>{message.content}</div>
        ) : (
          <>
            <SafeStructuredText content={message.content} />
            <VoiceControls text={message.content} />
          </>
        )}
      </div>
      <div className="ai-msg-footer tabular-nums">
        <span>{isUser ? 'You' : 'Meridian AI Assistant'}</span>
        {message.createdAt && (
          <>
            <span aria-hidden="true">·</span>
            <span>{formatDateTime(message.createdAt)}</span>
          </>
        )}
      </div>
    </div>
  );
}
