import Chatbot from '../components/ai/Chatbot.jsx';

export default function AIChatbot() {
  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Meridian AI Assistant</h1>
          <p>
            Conversational hospital intelligence and voice-enabled assistant tailored to your
            verified portal role.
          </p>
        </div>
      </div>

      <Chatbot />
    </div>
  );
}
