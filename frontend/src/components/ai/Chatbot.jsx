import { useState, useEffect, useCallback, useRef } from 'react';
import { AlertTriangle, Bot, MessageSquarePlus, Sparkles, Trash2 } from 'lucide-react';
import api from '../../services/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import LoadingSpinner from '../LoadingSpinner.jsx';
import ConfirmationDialog from '../ConfirmationDialog.jsx';
import ChatMessage from './ChatMessage.jsx';
import ChatInput from './ChatInput.jsx';
import TypingIndicator from './TypingIndicator.jsx';
import { formatDateTime, getErrorMessage } from '../../utils/formatters.js';
import './chatbot.css';

const ROLE_SUBTITLES = {
  patient: 'Patient Guide · Appointments, Billing, Prescriptions & Health Education',
  doctor: 'Physician Companion · Assigned Schedule, Patient Summaries & Clinical Navigation',
  admin: 'Operations Assistant · Bed Capacity, Appointments, Revenue & Emergency Overview',
};

export default function Chatbot() {
  const { user } = useAuth();
  const { showToast } = useToast();

  const [loadingList, setLoadingList] = useState(true);
  const [loadingThread, setLoadingThread] = useState(false);
  const [conversations, setConversations] = useState([]);
  const [suggestedPrompts, setSuggestedPrompts] = useState([]);
  const [activeConversationId, setActiveConversationId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [errorBanner, setErrorBanner] = useState('');
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const messagesEndRef = useRef(null);

  const loadConversations = useCallback(async ({ selectNewest = false } = {}) => {
    setLoadingList(true);
    try {
      const res = await api.get('/ai/conversations');
      const list = res.data?.conversations || [];
      setConversations(list);
      setSuggestedPrompts(res.data?.suggestedPrompts || []);

      if (selectNewest && list.length > 0) {
        setActiveConversationId(list[0]._id);
      }
    } catch (err) {
      setErrorBanner(getErrorMessage(err, 'Unable to load Meridian AI Assistant conversations.'));
    } finally {
      setLoadingList(false);
    }
  }, []);

  const loadConversationDetail = useCallback(
    async (convId) => {
      if (!convId) {
        setMessages([]);
        return;
      }
      setLoadingThread(true);
      setErrorBanner('');
      try {
        const res = await api.get(`/ai/conversations/${convId}`);
        setMessages(res.data?.conversation?.messages || []);
      } catch (err) {
        showToast(getErrorMessage(err, 'Unable to load conversation messages.'), 'error');
      } finally {
        setLoadingThread(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    loadConversations({ selectNewest: true });
  }, [loadConversations]);

  useEffect(() => {
    if (activeConversationId) {
      loadConversationDetail(activeConversationId);
    } else {
      setMessages([]);
    }
  }, [activeConversationId, loadConversationDetail]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending]);

  const handleNewChat = () => {
    setActiveConversationId(null);
    setMessages([]);
    setErrorBanner('');
  };

  const handleClearConversation = async () => {
    if (!activeConversationId) {
      handleNewChat();
      setConfirmClearOpen(false);
      return;
    }

    try {
      await api.delete(`/ai/conversations/${activeConversationId}`);
      setConversations((prev) => prev.filter((c) => c._id !== activeConversationId));
      setActiveConversationId(null);
      setMessages([]);
      setErrorBanner('');
      showToast('Conversation cleared.');
    } catch (err) {
      showToast(getErrorMessage(err, 'Unable to clear conversation.'), 'error');
    } finally {
      setConfirmClearOpen(false);
    }
  };

  const sendMessageText = async (rawText) => {
    const trimmed = String(rawText || '').trim();
    if (!trimmed || sending) return;

    setErrorBanner('');
    setSending(true);
    const optimisticUserMsg = {
      _id: `temp-${Date.now()}`,
      sender: 'user',
      content: trimmed,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUserMsg]);
    setInput('');

    try {
      const res = await api.post('/ai/chat', {
        conversationId: activeConversationId || undefined,
        message: trimmed,
      });

      const returnedConv = res.data?.conversation;
      const newConvId = res.data?.conversationId || returnedConv?._id;
      if (returnedConv?.messages) {
        setMessages(returnedConv.messages);
      } else if (res.data?.assistantMessage) {
        setMessages((prev) => [...prev, res.data.assistantMessage]);
      }

      if (newConvId && newConvId !== activeConversationId) {
        setActiveConversationId(newConvId);
      }
      await loadConversations();
    } catch (err) {
      const msg = getErrorMessage(
        err,
        'Meridian AI Assistant could not respond right now. Please try again.'
      );
      setErrorBanner(msg);
      setMessages((prev) => prev.filter((m) => m._id !== optimisticUserMsg._id));
      setInput(trimmed);
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (e) => {
    if (e) e.preventDefault();
    sendMessageText(input);
  };

  const role = user?.role || 'patient';

  return (
    <div className="ai-page-wrap">
      <div className="ai-safety-notice" role="note">
        <AlertTriangle size={17} style={{ flexShrink: 0, marginTop: '2px' }} />
        <span>
          <strong>Clinical Safety Notice:</strong> Meridian AI Assistant provides general hospital
          and educational guidance only. It does not diagnose medical conditions or prescribe
          medications. For emergencies, do not wait for the chatbot — call{' '}
          <strong>112</strong> (in India) or local emergency services immediately.
        </span>
      </div>

      {errorBanner && (
        <div className="alert-banner alert-banner--error" role="alert">
          <span>{errorBanner}</span>
        </div>
      )}

      <div className="ai-chat-layout">
        <aside className="ai-history-sidebar" aria-label="AI conversation history">
          <div className="ai-history-header">
            <span className="ai-history-title">Conversations</span>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={handleNewChat}
              disabled={sending}
            >
              <MessageSquarePlus size={14} />
              New Chat
            </button>
          </div>

          <div className="ai-history-list">
            {loadingList ? (
              <div className="ai-history-empty">Loading chats...</div>
            ) : conversations.length === 0 ? (
              <div className="ai-history-empty">
                No saved conversations yet. Start asking a question on the right.
              </div>
            ) : (
              conversations.map((conv) => (
                <button
                  key={conv._id}
                  type="button"
                  className={`ai-history-item ${
                    activeConversationId === conv._id ? 'is-active' : ''
                  }`}
                  onClick={() => setActiveConversationId(conv._id)}
                  disabled={sending}
                >
                  <span className="ai-history-item-title">{conv.title || 'New Chat'}</span>
                  <span className="ai-history-item-meta tabular-nums">
                    {conv.messageCount || 0} msgs · {formatDateTime(conv.lastMessageAt)}
                  </span>
                </button>
              ))
            )}
          </div>
        </aside>

        <section className="ai-main-pane" aria-label="Meridian AI Assistant conversation">
          <div className="ai-main-header">
            <div className="ai-header-identity">
              <div className="ai-avatar-badge" aria-hidden="true">
                <Bot size={19} />
              </div>
              <div>
                <h2 className="ai-header-title">Meridian AI Assistant</h2>
                <div className="ai-header-sub">
                  {ROLE_SUBTITLES[role] || 'Hospital AI Assistant'}
                </div>
              </div>
            </div>

            <div className="ai-header-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleNewChat}
                disabled={sending}
              >
                <MessageSquarePlus size={14} />
                New Chat
              </button>
              {activeConversationId && (
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => setConfirmClearOpen(true)}
                  disabled={sending}
                >
                  <Trash2 size={14} />
                  Clear Conversation
                </button>
              )}
            </div>
          </div>

          <div className="ai-messages-scroll">
            {loadingThread ? (
              <LoadingSpinner label="Loading conversation history..." />
            ) : messages.length === 0 ? (
              <div className="ai-welcome-box">
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                  <Sparkles size={17} style={{ color: 'var(--brand-teal)' }} />
                  <span className="ai-welcome-greeting" style={{ marginBottom: 0 }}>
                    Hello! I&apos;m Meridian AI Assistant. How can I help you today?
                  </span>
                </div>
                <p className="ai-welcome-desc">
                  Ask questions about your authorized Meridian Health records, hospital portal
                  workflows, or general healthcare topics. You can also listen to any response with
                  voice playback.
                </p>

                {suggestedPrompts.length > 0 && (
                  <>
                    <div className="ai-suggestions-label">Suggested questions for your role</div>
                    <div className="ai-suggestions-grid">
                      {suggestedPrompts.map((promptText, idx) => (
                        <button
                          key={idx}
                          type="button"
                          className="ai-suggestion-btn"
                          onClick={() => sendMessageText(promptText)}
                          disabled={sending}
                        >
                          {promptText}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            ) : (
              messages.map((msg, idx) => (
                <ChatMessage key={msg._id || idx} message={msg} />
              ))
            )}

            {sending && <TypingIndicator />}
            <div ref={messagesEndRef} />
          </div>

          <ChatInput
            value={input}
            onChange={setInput}
            onSubmit={handleSubmit}
            disabled={sending}
          />
        </section>
      </div>

      <ConfirmationDialog
        isOpen={confirmClearOpen}
        onClose={() => setConfirmClearOpen(false)}
        onConfirm={handleClearConversation}
        title="Clear Conversation"
        confirmLabel="Clear"
        message="Remove this AI assistant conversation from your history? This will not affect any hospital medical records, appointments, or billing."
      />
    </div>
  );
}
