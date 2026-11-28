import mongoose from 'mongoose';
import AiConversation from '../models/AiConversation.js';
import {
  buildAuthorizedHospitalContext,
  generateGeminiReply,
  getSuggestedPromptsForRole,
  synthesizeMurfSpeech,
} from '../utils/aiService.js';

const MAX_STORED_MESSAGES = 40;
const CHAT_RATE_LIMIT = { maxRequests: 20, windowMs: 60 * 1000 };
const TTS_RATE_LIMIT = { maxRequests: 15, windowMs: 60 * 1000 };

const rateBuckets = new Map();

const checkUserRateLimit = (userId, scope, { maxRequests, windowMs }) => {
  const now = Date.now();
  const key = `${scope}:${String(userId)}`;
  const existing = (rateBuckets.get(key) || []).filter((ts) => now - ts < windowMs);

  if (existing.length >= maxRequests) {
    const oldest = existing[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    rateBuckets.set(key, existing);
    return { allowed: false, retryAfterSeconds };
  }

  existing.push(now);
  rateBuckets.set(key, existing);
  return { allowed: true, retryAfterSeconds: 0 };
};

const makeTitleFromMessage = (text) => {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'New Chat';
  return clean.length > 56 ? `${clean.slice(0, 53)}...` : clean;
};

export const getAiConversations = async (req, res, next) => {
  try {
    const conversations = await AiConversation.find({
      user: req.user._id,
      role: req.user.role,
    })
      .sort({ lastMessageAt: -1 })
      .limit(15)
      .select('title role lastMessageAt createdAt messages')
      .lean();

    const formatted = conversations.map((c) => ({
      _id: c._id,
      title: c.title,
      role: c.role,
      messageCount: (c.messages || []).length,
      lastMessageAt: c.lastMessageAt,
      createdAt: c.createdAt,
    }));

    return res.status(200).json({
      success: true,
      role: req.user.role,
      suggestedPrompts: getSuggestedPromptsForRole(req.user.role),
      conversations: formatted,
    });
  } catch (error) {
    return next(error);
  }
};

export const createAiConversation = async (req, res, next) => {
  try {
    const conversation = await AiConversation.create({
      user: req.user._id,
      role: req.user.role,
      title: 'New Chat',
      messages: [],
      lastMessageAt: new Date(),
    });

    return res.status(201).json({
      success: true,
      conversation,
    });
  } catch (error) {
    return next(error);
  }
};

export const getAiConversationById = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid conversation ID.' });
    }

    const conversation = await AiConversation.findById(id);
    if (!conversation) {
      return res.status(404).json({ success: false, message: 'Conversation not found.' });
    }

    if (String(conversation.user) !== String(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'You are not authorized to access this conversation.',
      });
    }

    return res.status(200).json({
      success: true,
      conversation,
    });
  } catch (error) {
    return next(error);
  }
};

export const deleteAiConversation = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid conversation ID.' });
    }

    const conversation = await AiConversation.findById(id);
    if (!conversation) {
      return res.status(404).json({ success: false, message: 'Conversation not found.' });
    }

    if (String(conversation.user) !== String(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'You are not authorized to clear this conversation.',
      });
    }

    await AiConversation.deleteOne({ _id: conversation._id });

    return res.status(200).json({
      success: true,
      message: 'Conversation cleared.',
    });
  } catch (error) {
    return next(error);
  }
};

export const chatWithAssistant = async (req, res, next) => {
  try {
    const limit = checkUserRateLimit(req.user._id, 'chat', CHAT_RATE_LIMIT);
    if (!limit.allowed) {
      return res.status(429).json({
        success: false,
        code: 'RATE_LIMITED',
        message: `Too many messages sent in a short window. Please wait ${limit.retryAfterSeconds} seconds and try again.`,
      });
    }

    if (typeof req.body?.message !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Message text must be a string.',
      });
    }

    const trimmedMessage = req.body.message.trim();
    if (!trimmedMessage) {
      return res.status(400).json({
        success: false,
        message: 'Please enter a message before sending.',
      });
    }
    if (trimmedMessage.length > 2000) {
      return res.status(400).json({
        success: false,
        message: 'Message cannot exceed 2000 characters.',
      });
    }

    let conversation = null;
    if (req.body.conversationId) {
      if (!mongoose.isValidObjectId(req.body.conversationId)) {
        return res.status(400).json({ success: false, message: 'Invalid conversation ID.' });
      }
      conversation = await AiConversation.findById(req.body.conversationId);
      if (!conversation) {
        return res.status(404).json({ success: false, message: 'Conversation not found.' });
      }
      if (
        String(conversation.user) !== String(req.user._id) ||
        conversation.role !== req.user.role
      ) {
        return res.status(403).json({
          success: false,
          message: 'You are not authorized to access this conversation.',
        });
      }
    } else {
      conversation = new AiConversation({
        user: req.user._id,
        role: req.user.role,
        title: makeTitleFromMessage(trimmedMessage),
        messages: [],
      });
    }

    const { summaryText, groundingUsed } = await buildAuthorizedHospitalContext(req);

    const replyText = await generateGeminiReply({
      role: req.user.role,
      userName: req.user.name,
      history: conversation.messages,
      message: trimmedMessage,
      contextText: summaryText,
    });

    const now = new Date();
    if (!conversation.title || conversation.title === 'New Chat') {
      conversation.title = makeTitleFromMessage(trimmedMessage);
    }

    conversation.messages.push(
      { sender: 'user', content: trimmedMessage, groundingUsed: false, createdAt: now },
      { sender: 'assistant', content: replyText, groundingUsed, createdAt: new Date() }
    );

    if (conversation.messages.length > MAX_STORED_MESSAGES) {
      conversation.messages = conversation.messages.slice(-MAX_STORED_MESSAGES);
    }

    conversation.lastMessageAt = new Date();
    await conversation.save();

    const assistantMessage = conversation.messages[conversation.messages.length - 1];

    return res.status(200).json({
      success: true,
      role: req.user.role,
      conversationId: conversation._id,
      title: conversation.title,
      reply: replyText,
      assistantMessage,
      conversation,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code || 'AI_ERROR',
        message: error.message,
      });
    }
    return next(error);
  }
};

export const generateVoicePlayback = async (req, res, next) => {
  try {
    const limit = checkUserRateLimit(req.user._id, 'tts', TTS_RATE_LIMIT);
    if (!limit.allowed) {
      return res.status(429).json({
        success: false,
        code: 'RATE_LIMITED',
        message: `Too many voice playback requests. Please wait ${limit.retryAfterSeconds} seconds.`,
      });
    }

    if (typeof req.body?.text !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Text payload must be a string.',
      });
    }

    const trimmed = req.body.text.trim();
    if (!trimmed) {
      return res.status(400).json({
        success: false,
        message: 'Text is required for voice synthesis.',
      });
    }
    if (trimmed.length > 2500) {
      return res.status(400).json({
        success: false,
        message: 'Text for voice synthesis cannot exceed 2500 characters.',
      });
    }

    const audio = await synthesizeMurfSpeech(trimmed);

    return res.status(200).json({
      success: true,
      ...audio,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code || 'TTS_ERROR',
        message: error.message,
      });
    }
    return next(error);
  }
};
