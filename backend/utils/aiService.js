import { GoogleGenAI } from '@google/genai';
import Patient from '../models/Patient.js';
import Doctor from '../models/Doctor.js';
import Appointment from '../models/Appointment.js';
import MedicalRecord from '../models/MedicalRecord.js';
import Billing from '../models/Billing.js';
import BedInventory from '../models/BedInventory.js';
import EmergencyRequest from '../models/EmergencyRequest.js';
import { getTodayDateString } from './validators.js';

const GEMINI_MODEL = 'gemini-4-hydrogen';
const GEMINI_TIMEOUT_MS = 25000;
const MURF_TIMEOUT_MS = 20000;
const MURF_ENDPOINT = 'https://api.murf.ai/v1/speech/generate';

const SUGGESTED_PROMPTS = {
  patient: [
    'What appointments do I have scheduled?',
    'How can I view my prescriptions and medical records?',
    'Do I have any pending billing invoices?',
    'What is the difference between booking an appointment and submitting an emergency request?',
  ],
  doctor: [
    'What appointments are assigned to me today and upcoming?',
    'How do I access my assigned patients and write medical records?',
    'Summarize my active assigned patient count and schedule.',
    'How do I update my weekly availability slots?',
  ],
  admin: [
    'What is the current hospital bed availability across departments?',
    'How many appointments and emergency requests are currently active?',
    'Summarize hospital billing and collected vs pending revenue.',
    'How do I add a new doctor or assign a bed to an emergency request?',
  ],
};

export const getSuggestedPromptsForRole = (role) =>
  SUGGESTED_PROMPTS[role] || SUGGESTED_PROMPTS.patient;

const createGeminiClient = () => {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
};

const formatDateShort = (val) => {
  if (!val) return 'Unknown date';
  try {
    return new Date(val).toISOString().slice(0, 10);
  } catch {
    return 'Unknown date';
  }
};

/**
 * Fetches strictly role-scoped, read-only hospital context from MongoDB
 * using the authenticated database identity (req.user / req.patientProfile / req.doctorProfile).
 */
export const buildAuthorizedHospitalContext = async (req) => {
  const role = req.user.role;
  const today = getTodayDateString();

  if (role === 'patient') {
    if (!req.patientProfile) {
      return {
        summaryText: 'Patient profile record was not found for this account.',
        groundingUsed: false,
      };
    }

    const patient = await Patient.findById(req.patientProfile._id)
      .populate({
        path: 'assignedDoctor',
        select: 'department specialization doctorCode isActive',
        populate: { path: 'user', select: 'name' },
      })
      .lean();

    const [appointments, records, bills, emergencies] = await Promise.all([
      Appointment.find({ patient: req.patientProfile._id })
        .sort({ appointmentDate: -1, startMinutes: -1 })
        .limit(10)
        .populate({
          path: 'doctor',
          select: 'department specialization',
          populate: { path: 'user', select: 'name' },
        })
        .lean(),
      MedicalRecord.find({ patient: req.patientProfile._id })
        .sort({ visitDate: -1 })
        .limit(5)
        .populate({ path: 'doctor', select: 'department', populate: { path: 'user', select: 'name' } })
        .lean(),
      Billing.find({ patient: req.patientProfile._id })
        .sort({ createdAt: -1 })
        .limit(8)
        .select('invoiceNumber totalAmount paymentStatus paymentMethod dueDate createdAt items')
        .lean(),
      EmergencyRequest.find({ patient: req.patientProfile._id })
        .sort({ createdAt: -1 })
        .limit(3)
        .select('requestCode category urgencyLevel status allocatedDepartment allocatedBedNumber submittedAt')
        .lean(),
    ]);

    const snapshot = {
      todayDate: today,
      patientAccount: {
        name: req.user.name,
        patientCode: patient?.patientCode || 'Pending',
        bloodGroup: patient?.bloodGroup || 'Unknown',
        assignedDoctor: patient?.assignedDoctor?.user?.name
          ? `Dr. ${patient.assignedDoctor.user.name} (${patient.assignedDoctor.department}, ${patient.assignedDoctor.specialization})`
          : 'None assigned',
      },
      appointments: appointments.map((a) => ({
        date: a.appointmentDate,
        time: `${a.startTime}-${a.endTime}`,
        department: a.department,
        doctor: a.doctor?.user?.name ? `Dr. ${a.doctor.user.name}` : 'Assigned Physician',
        status: a.status,
        reason: a.reason,
      })),
      medicalRecordsAndPrescriptions: records.map((r) => ({
        visitDate: formatDateShort(r.visitDate),
        doctor: r.doctor?.user?.name ? `Dr. ${r.doctor.user.name}` : 'Physician',
        diagnosis: r.diagnosis,
        followUpDate: r.followUpDate || null,
        prescriptions: (r.prescriptions || []).map((rx) => ({
          medicine: rx.medicineName,
          dosage: rx.dosage,
          frequency: rx.frequency,
          duration: rx.duration,
          instructions: rx.instructions || '',
        })),
      })),
      billingInvoices: bills.map((b) => ({
        invoiceNumber: b.invoiceNumber,
        amount: b.totalAmount,
        status: b.paymentStatus,
        dueDate: formatDateShort(b.dueDate),
        services: (b.items || []).map((i) => i.description),
      })),
      emergencyRequests: emergencies.map((e) => ({
        requestCode: e.requestCode,
        category: e.category,
        urgencyLevel: e.urgencyLevel,
        status: e.status,
        allocatedBed: e.allocatedBedNumber
          ? `${e.allocatedDepartment} (${e.allocatedBedNumber})`
          : null,
        submittedDate: formatDateShort(e.submittedAt),
      })),
    };

    return {
      summaryText: JSON.stringify(snapshot, null, 2),
      groundingUsed: true,
    };
  }

  if (role === 'doctor') {
    if (!req.doctorProfile) {
      return {
        summaryText: 'Doctor profile record was not found for this account.',
        groundingUsed: false,
      };
    }

    const doctorId = req.doctorProfile._id;
    const [appointments, assignedPatients, recentRecords] = await Promise.all([
      Appointment.find({
        doctor: doctorId,
        appointmentDate: { $gte: today },
        status: { $in: ['Pending', 'Approved'] },
      })
        .sort({ appointmentDate: 1, startMinutes: 1 })
        .limit(12)
        .populate({
          path: 'patient',
          select: 'patientCode',
          populate: { path: 'user', select: 'name' },
        })
        .lean(),
      Patient.find({ assignedDoctor: doctorId, isArchived: false })
        .limit(15)
        .select('patientCode bloodGroup allergies chronicConditions')
        .populate('user', 'name')
        .lean(),
      MedicalRecord.find({ doctor: doctorId })
        .sort({ visitDate: -1 })
        .limit(8)
        .populate({
          path: 'patient',
          select: 'patientCode',
          populate: { path: 'user', select: 'name' },
        })
        .lean(),
    ]);

    const snapshot = {
      todayDate: today,
      doctorProfile: {
        name: `Dr. ${req.user.name}`,
        department: req.doctorProfile.department,
        specialization: req.doctorProfile.specialization,
        availableDays: req.doctorProfile.availableDays || [],
        workingHours: req.doctorProfile.workingHours || {},
      },
      assignedPatientsCount: assignedPatients.length,
      assignedPatients: assignedPatients.map((p) => ({
        name: p.user?.name || 'Patient',
        patientCode: p.patientCode || 'N/A',
        bloodGroup: p.bloodGroup || 'Unknown',
        allergies: p.allergies || [],
        chronicConditions: p.chronicConditions || [],
      })),
      upcomingAndTodayAppointments: appointments.map((a) => ({
        date: a.appointmentDate,
        time: `${a.startTime}-${a.endTime}`,
        patientName: a.patient?.user?.name || 'Patient',
        patientCode: a.patient?.patientCode || 'N/A',
        status: a.status,
        reason: a.reason,
      })),
      recentRecordsAuthored: recentRecords.map((r) => ({
        visitDate: formatDateShort(r.visitDate),
        patientName: r.patient?.user?.name || 'Patient',
        patientCode: r.patient?.patientCode || 'N/A',
        diagnosis: r.diagnosis,
        prescriptionCount: (r.prescriptions || []).length,
      })),
    };

    return {
      summaryText: JSON.stringify(snapshot, null, 2),
      groundingUsed: true,
    };
  }

  // Admin: Strictly aggregate operational metrics, bed inventory, billing totals, and emergency queue statuses
  const [
    totalActivePatients,
    totalDoctors,
    activeDoctors,
    totalAppointments,
    todaysAppointments,
    appointmentStatusCounts,
    billingSummary,
    bedInventories,
    emergencyCounts,
    activeEmergencies,
  ] = await Promise.all([
    Patient.countDocuments({ isArchived: false }),
    Doctor.countDocuments({}),
    Doctor.countDocuments({ isActive: true }),
    Appointment.countDocuments({}),
    Appointment.countDocuments({ appointmentDate: today, status: { $ne: 'Cancelled' } }),
    Appointment.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Billing.aggregate([
      { $group: { _id: '$paymentStatus', totalAmount: { $sum: '$totalAmount' }, count: { $sum: 1 } } },
    ]),
    BedInventory.find({}).sort({ department: 1 }).lean(),
    EmergencyRequest.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    EmergencyRequest.find({ status: { $in: ['New', 'Acknowledged', 'Ambulance Arranged', 'Bed Reserved'] } })
      .sort({ createdAt: -1 })
      .limit(8)
      .select('requestCode category urgencyLevel status allocatedDepartment allocatedBedNumber submittedAt')
      .lean(),
  ]);

  const bedTotals = bedInventories.reduce(
    (acc, item) => {
      acc.totalBeds += item.totalBeds || 0;
      acc.availableBeds += item.availableBeds || 0;
      acc.occupiedBeds += item.occupiedBeds || 0;
      acc.reservedBeds += item.reservedBeds || 0;
      return acc;
    },
    { totalBeds: 0, availableBeds: 0, occupiedBeds: 0, reservedBeds: 0 }
  );

  const snapshot = {
    todayDate: today,
    hospitalOperations: {
      totalActivePatients,
      totalDoctors,
      activeDoctors,
      totalAppointments,
      todaysAppointments,
      appointmentStatusBreakdown: appointmentStatusCounts.reduce((acc, s) => {
        acc[s._id] = s.count;
        return acc;
      }, {}),
    },
    billingOverview: billingSummary.map((b) => ({
      paymentStatus: b._id,
      invoiceCount: b.count,
      totalAmount: b.totalAmount,
    })),
    bedInventory: {
      summary: bedTotals,
      departments: bedInventories.map((b) => ({
        department: b.department,
        wardName: b.wardName,
        totalBeds: b.totalBeds,
        availableBeds: b.availableBeds,
        occupiedBeds: b.occupiedBeds,
        reservedBeds: b.reservedBeds,
        isDemoData: Boolean(b.isDemoData),
      })),
    },
    emergencyQueue: {
      countsByStatus: emergencyCounts.reduce((acc, s) => {
        acc[s._id] = s.count;
        return acc;
      }, {}),
      activeRequests: activeEmergencies.map((e) => ({
        requestCode: e.requestCode,
        category: e.category,
        urgencyLevel: e.urgencyLevel,
        status: e.status,
        allocatedBed: e.allocatedBedNumber
          ? `${e.allocatedDepartment} (${e.allocatedBedNumber})`
          : null,
        submittedDate: formatDateShort(e.submittedAt),
      })),
    },
  };

  return {
    summaryText: JSON.stringify(snapshot, null, 2),
    groundingUsed: true,
  };
};

const buildSystemInstruction = (role, userName, contextText) => {
  const sharedSafety = [
    'You are Meridian AI Assistant, the conversational healthcare and hospital operations assistant inside Meridian Health — Hospital Management System.',
    'SAFETY & ACCURACY RULES (STRICT):',
    '1. You are an informational assistant, NOT a physician. Never claim to diagnose any medical condition, never prescribe medications, never advise altering or stopping prescribed dosages, and never replace licensed clinical judgment.',
    '2. Encourage patients to consult their qualified doctor for any medical decision or symptom evaluation.',
    '3. EMERGENCY PROTOCOL: If a user describes urgent, severe, or life-threatening symptoms (e.g., chest pain, severe breathing difficulty, stroke signs, heavy bleeding, unconsciousness), instruct them immediately NOT to wait for the AI assistant or private chat — tell them to call 112 (in India) or local emergency services right away, and seek immediate emergency medical care. Also note that submitting an in-app Emergency Request notifies hospital coordinators but does not automatically dispatch an ambulance.',
    '4. NO FABRICATION: Never invent appointments, lab results, prescriptions, bed counts, statistics, or patient details. If requested information is absent from the verified hospital snapshot below, state clearly that it could not be found or is unavailable in your current records.',
    '5. CLEAR ATTRIBUTION: Clearly distinguish information retrieved from Meridian Health hospital records (e.g. "From your Meridian Health records:") versus general medical education or general knowledge.',
    '6. READ-ONLY ACCESS: You cannot create, modify, or cancel database records directly. Guide users to the appropriate page in their Meridian Health portal to perform actions.',
    '7. Keep responses clear, well-structured, friendly, concise, and helpful. Ask clarifying questions when a request is ambiguous.',
  ].join('\n');

  let roleInstructions = '';
  if (role === 'patient') {
    roleInstructions = [
      `CURRENT AUTHENTICATED ROLE: Patient (${userName}).`,
      'Help this patient understand Meridian Health services, navigate portal pages (/patient/book-appointment, /patient/appointments, /patient/medical-records, /patient/prescriptions, /patient/billing, /patient/messages, /patient/emergency), understand their own appointments, bills, medical records, and prescriptions already prescribed by their doctor, and answer general health education questions in clear, everyday language.',
      'Only reference records belonging strictly to this patient from the snapshot below. Never claim access to other patients.',
    ].join('\n');
  } else if (role === 'doctor') {
    roleInstructions = [
      `CURRENT AUTHENTICATED ROLE: Doctor (Dr. ${userName}).`,
      'Assist this physician with their assigned appointments, assigned patient summaries, clinical record navigation (/doctor/appointments, /doctor/patients, /doctor/medical-records, /doctor/prescriptions, /doctor/availability, /doctor/messages), and hospital workflow questions.',
      'Only reference patients and appointments assigned to this doctor in the snapshot below. Do not independently diagnose patients or prescribe treatments.',
    ].join('\n');
  } else {
    roleInstructions = [
      `CURRENT AUTHENTICATED ROLE: Hospital Administrator (${userName}).`,
      'Assist this administrator with hospital dashboard KPIs, appointment statistics, doctor/patient management workflows (/admin/doctors, /admin/patients, /admin/appointments), billing and revenue analytics (/admin/billing, /admin/revenue), bed inventory (/admin/beds), and emergency coordination statuses (/admin/emergency).',
      'Do not expose sensitive clinical patient diagnoses or private clinical chat details unnecessarily; stick to operational metrics and administrative workflows.',
    ].join('\n');
  }

  return [
    sharedSafety,
    '',
    roleInstructions,
    '',
    '[VERIFIED MERIDIAN HEALTH DATABASE SNAPSHOT FOR CURRENT SESSION]',
    contextText,
    '[END SNAPSHOT]',
  ].join('\n');
};

export const generateGeminiReply = async ({ role, userName, history, message, contextText }) => {
  const ai = createGeminiClient();
  if (!ai) {
    const err = new Error('Gemini API key is not configured on the backend.');
    err.statusCode = 503;
    err.code = 'GEMINI_NOT_CONFIGURED';
    throw err;
  }

  const systemInstruction = buildSystemInstruction(role, userName, contextText);
  const recentHistory = (history || []).slice(-12);

  const contents = [
    ...recentHistory.map((m) => ({
      role: m.sender === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(m.content || '') }],
    })),
    {
      role: 'user',
      parts: [{ text: String(message || '') }],
    },
  ];

  let timeoutId = null;
  try {
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        const timeoutErr = new Error('Gemini request timed out. Please try again.');
        timeoutErr.statusCode = 504;
        timeoutErr.code = 'GEMINI_TIMEOUT';
        reject(timeoutErr);
      }, GEMINI_TIMEOUT_MS);
    });

    const response = await Promise.race([
      ai.models.generateContent({
        model: GEMINI_MODEL,
        contents,
        config: {
          systemInstruction,
        },
      }),
      timeoutPromise,
    ]);

    const replyText = (response?.text || '').trim();
    if (!replyText) {
      const emptyErr = new Error('The AI assistant returned an empty response. Please try rephrasing your question.');
      emptyErr.statusCode = 502;
      emptyErr.code = 'GEMINI_EMPTY_RESPONSE';
      throw emptyErr;
    }

    return replyText;
  } catch (error) {
    if (error.statusCode && error.code) {
      throw error;
    }
    const rawMsg = String(error?.message || '');
    const status = Number(error?.status || error?.statusCode || 0);

    if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(rawMsg)) {
      const quotaErr = new Error(
        'Meridian AI Assistant has reached its current Gemini API usage quota. Please wait a moment and try again later.'
      );
      quotaErr.statusCode = 429;
      quotaErr.code = 'GEMINI_QUOTA_EXCEEDED';
      throw quotaErr;
    }

    if (status === 400 || status === 401 || status === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(rawMsg)) {
      const authErr = new Error(
        'The AI service credentials could not be verified. Please contact the system administrator.'
      );
      authErr.statusCode = 502;
      authErr.code = 'GEMINI_AUTH_ERROR';
      throw authErr;
    }

    const upstreamErr = new Error('Unable to reach the Gemini AI service right now. Please try again shortly.');
    upstreamErr.statusCode = 502;
    upstreamErr.code = 'GEMINI_ERROR';
    throw upstreamErr;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
};

const prepareTextForSpeech = (rawText) => {
  const cleaned = String(rawText || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned.slice(0, 2500);
};

export const synthesizeMurfSpeech = async (rawText) => {
  const murfKey = (process.env.MURF_API_KEY || '').trim();
  if (!murfKey) {
    const err = new Error(
      'Voice playback is currently unavailable because the Murf API key is not configured on the server.'
    );
    err.statusCode = 503;
    err.code = 'MURF_NOT_CONFIGURED';
    throw err;
  }

  const speechText = prepareTextForSpeech(rawText);
  if (!speechText) {
    const err = new Error('No speakable text provided for voice synthesis.');
    err.statusCode = 400;
    err.code = 'MURF_EMPTY_TEXT';
    throw err;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MURF_TIMEOUT_MS);

  try {
    const response = await fetch(MURF_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'api-key': murfKey,
      },
      body: JSON.stringify({
        text: speechText,
        voiceId: 'en-US-natalie',
        format: 'MP3',
        channelType: 'MONO',
      }),
      signal: controller.signal,
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      const upstreamDetail = data?.errorMessage || data?.message || '';
      console.error('[Murf TTS Error]', response.status, upstreamDetail);

      if (response.status === 429) {
        const err = new Error('Voice synthesis quota reached. Please try again later.');
        err.statusCode = 429;
        err.code = 'MURF_QUOTA_EXCEEDED';
        throw err;
      }
      if (response.status === 401 || response.status === 403) {
        const err = new Error(
          upstreamDetail || 'Voice service authentication failed. Please verify the Murf API key.'
        );
        err.statusCode = 502;
        err.code = 'MURF_AUTH_ERROR';
        throw err;
      }
      if (response.status === 402) {
        const err = new Error('Murf account has insufficient credits for voice playback.');
        err.statusCode = 402;
        err.code = 'MURF_INSUFFICIENT_CREDITS';
        throw err;
      }
      if (response.status === 400) {
        const err = new Error(
          upstreamDetail || 'Voice synthesis request was rejected by Murf API.'
        );
        err.statusCode = 400;
        err.code = 'MURF_BAD_REQUEST';
        throw err;
      }
      const err = new Error('Voice playback service returned an error. Please try again.');
      err.statusCode = 502;
      err.code = 'MURF_ERROR';
      throw err;
    }

    if (data?.audioFile) {
      return {
        audioUrl: data.audioFile,
        audioLength: data.audioLengthInSeconds ?? data.audioLength ?? null,
      };
    }

    if (data?.encodedAudio) {
      return {
        audioDataUrl: `data:audio/mpeg;base64,${data.encodedAudio}`,
        audioLength: data.audioLengthInSeconds ?? data.audioLength ?? null,
      };
    }

    const emptyErr = new Error('Voice service returned no playable audio data.');
    emptyErr.statusCode = 502;
    emptyErr.code = 'MURF_EMPTY_AUDIO';
    throw emptyErr;
  } catch (error) {
    if (error.name === 'AbortError') {
      const timeoutErr = new Error('Voice generation timed out. Please try again.');
      timeoutErr.statusCode = 504;
      timeoutErr.code = 'MURF_TIMEOUT';
      throw timeoutErr;
    }
    if (error.statusCode && error.code) {
      throw error;
    }
    const netErr = new Error('Unable to connect to the voice playback service right now.');
    netErr.statusCode = 502;
    netErr.code = 'MURF_NETWORK_ERROR';
    throw netErr;
  } finally {
    clearTimeout(timeout);
  }
};
