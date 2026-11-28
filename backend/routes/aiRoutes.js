import express from 'express';
import {
  chatWithAssistant,
  createAiConversation,
  deleteAiConversation,
  generateVoicePlayback,
  getAiConversationById,
  getAiConversations,
} from '../controllers/aiController.js';
import { authorizeRoles, protect } from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect);
router.use(authorizeRoles('patient', 'doctor', 'admin'));

router.get('/conversations', getAiConversations);
router.post('/conversations', createAiConversation);
router.get('/conversations/:id', getAiConversationById);
router.delete('/conversations/:id', deleteAiConversation);
router.post('/chat', chatWithAssistant);
router.post('/tts', generateVoicePlayback);

export default router;
