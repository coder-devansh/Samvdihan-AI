const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const http = require('http');
const { Server } = require('socket.io');
const nodemailer = require('nodemailer');
const { GoogleGenerativeAI } = require('@google/generative-ai');
require('dotenv').config();

// Initialize Gemini AI
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
let genAI = null;
let geminiModel = null;

if (GEMINI_API_KEY) {
  genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
  geminiModel = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' });
  console.log('✅ Gemini AI initialized');
} else {
  console.warn('⚠️ GEMINI_API_KEY not set - AI responses will be mocked');
}

const { connectDB, initializeAdmin, initializeAds, User, Lawyer, Admin, Chat, Consultation, Ad, Payment } = require('./database');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'samvidhanai_secret_key_2026';

// Email transporter (configure with your SMTP)
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.gmail.com',
  port: process.env.SMTP_PORT || 587,
  secure: false,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS
  }
});

// Middleware
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// OTP Generation
const generateOTP = () => Math.floor(100000 + Math.random() * 900000).toString();

// Authentication Middleware
const authMiddleware = async (req, res, next) => {
  try {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ message: 'Access denied' });
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (error) {
    res.status(401).json({ message: 'Invalid token' });
  }
};

// ==================== SOCKET.IO (Real-time chat) ====================
io.use((socket, next) => {
  const token = socket.handshake.auth.token;
  if (!token) return next(new Error('Authentication error'));
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    socket.user = decoded;
    next();
  } catch (err) {
    next(new Error('Authentication error'));
  }
}).on('connection', (socket) => {
  console.log('Socket connected:', socket.id);

  socket.on('join', ({ userId, lawyerId }) => {
    if (userId) socket.join(`user_${userId}`);
    if (lawyerId) socket.join(`lawyer_${lawyerId}`);
  });

  socket.on('sendMessage', async ({ from, to, message, role }) => {
    let chat = await Chat.findOne({ $or: [{ userId: from, lawyerId: to }, { userId: to, lawyerId: from }] });
    if (!chat) {
      chat = new Chat({ userId: role === 'user' ? from : to, lawyerId: role === 'lawyer' ? from : to, messages: [] });
      await chat.save();
    }
    const msg = { sender: role, content: message, timestamp: new Date() };
    await Chat.findByIdAndUpdate(chat._id, { $push: { messages: msg } });
    io.to(`user_${to}`).to(`lawyer_${to}`).emit('newMessage', msg);
  });

  socket.on('disconnect', () => console.log('Socket disconnected'));
});

// ==================== USER AUTHENTICATION ====================
app.post('/api/user/signup', async (req, res) => {
  try {
    const { fullName, email, phone, password } = req.body;
    const existingUser = await User.findOne({ $or: [{ email }, { phone }] });
    if (existingUser) return res.status(400).json({ message: 'Email or phone already registered' });

    const hashedPassword = await bcrypt.hash(password, 10);
    const emailOtp = generateOTP();
    const phoneOtp = generateOTP();

    const user = new User({
      fullName, email, phone,
      password: hashedPassword,
      emailOtp, phoneOtp,
      otpExpires: new Date(Date.now() + 10 * 60 * 1000)
    });

    await user.save();

    // In production, send actual emails/SMS here
    console.log(`\n========== USER OTP ==========`);
    console.log(`Email: ${email}`);
    console.log(`Email OTP: ${emailOtp}`);
    console.log(`Phone: ${phone}`);
    console.log(`Phone OTP: ${phoneOtp}`);
    console.log(`==============================\n`);

    res.json({ message: 'OTP sent', userId: user._id, emailOtp, phoneOtp });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/user/verify-otp', async (req, res) => {
  try {
    const { userId, emailOtp, phoneOtp } = req.body;
    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ message: 'User not found' });

    if (user.otpExpires < new Date()) return res.status(400).json({ message: 'OTP expired' });
    if (user.emailOtp !== emailOtp || user.phoneOtp !== phoneOtp) return res.status(400).json({ message: 'Invalid OTP' });

    user.isVerified = true;
    user.emailOtp = user.phoneOtp = null;
    await user.save();

    const token = jwt.sign({ userId: user._id, role: 'user', email: user.email }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ message: 'Verification successful', token, user: { id: user._id, fullName: user.fullName, email: user.email, isPremium: user.isPremium, consentGiven: user.consentGiven } });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/user/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ message: 'User not found' });

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) return res.status(400).json({ message: 'Invalid credentials' });
    if (!user.isVerified) return res.status(400).json({ message: 'Please verify your account first' });

    user.lastLogin = new Date();
    await user.save();

    const token = jwt.sign({ userId: user._id, role: 'user', email: user.email }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ message: 'Login successful', token, user: { id: user._id, fullName: user.fullName, email: user.email, phone: user.phone, isPremium: user.isPremium, consentGiven: user.consentGiven, adsRemoved: user.adsRemoved } });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ==================== FORGOT PASSWORD ====================
app.post('/api/user/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;
    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ message: 'User not found' });

    const otp = generateOTP();
    user.emailOtp = otp;
    user.otpExpires = new Date(Date.now() + 10 * 60 * 1000);
    await user.save();

    console.log(`\n========== FORGOT PASSWORD OTP ==========`);
    console.log(`Email: ${email}`);
    console.log(`OTP: ${otp}`);
    console.log(`=========================================\n`);

    res.json({ message: 'OTP sent' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/user/reset-password', async (req, res) => {
  try {
    const { email, otp, newPassword } = req.body;
    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (user.emailOtp !== otp || user.otpExpires < new Date()) {
      return res.status(400).json({ message: 'Invalid or expired OTP' });
    }
    user.password = await bcrypt.hash(newPassword, 10);
    user.emailOtp = null;
    await user.save();
    res.json({ message: 'Password reset successful' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ==================== LAWYER AUTHENTICATION ====================
app.post('/api/lawyer/signup', async (req, res) => {
  try {
    const { fullName, email, phone, password, barCouncilNumber, aadhaarNumber, specialization, experience, courtJurisdiction, address, bio } = req.body;
    const existingLawyer = await Lawyer.findOne({ $or: [{ email }, { phone }, { barCouncilNumber }] });
    if (existingLawyer) return res.status(400).json({ message: 'Email, phone or bar council number already registered' });

    const hashedPassword = await bcrypt.hash(password, 10);
    const emailOtp = generateOTP();
    const phoneOtp = generateOTP();

    const lawyer = new Lawyer({
      fullName, email, phone, password: hashedPassword,
      barCouncilNumber,
      aadhaarNumber,
      specialization: Array.isArray(specialization) ? specialization : specialization?.split(','),
      experience, courtJurisdiction, address, bio,
      emailOtp, phoneOtp,
      otpExpires: new Date(Date.now() + 10 * 60 * 1000)
    });

    await lawyer.save();

    console.log(`\n========== LAWYER OTP ==========`);
    console.log(`Email: ${email}`);
    console.log(`Email OTP: ${emailOtp}`);
    console.log(`Phone: ${phone}`);
    console.log(`Phone OTP: ${phoneOtp}`);
    console.log(`================================\n`);

    res.json({ message: 'OTP sent', lawyerId: lawyer._id, emailOtp, phoneOtp });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/lawyer/verify-otp', async (req, res) => {
  try {
    const { lawyerId, emailOtp, phoneOtp } = req.body;
    const lawyer = await Lawyer.findById(lawyerId);
    if (!lawyer) return res.status(404).json({ message: 'Lawyer not found' });
    if (lawyer.otpExpires < new Date()) return res.status(400).json({ message: 'OTP expired' });
    if (lawyer.emailOtp !== emailOtp || lawyer.phoneOtp !== phoneOtp) return res.status(400).json({ message: 'Invalid OTP' });

    lawyer.isVerified = true;
    lawyer.emailOtp = lawyer.phoneOtp = null;
    await lawyer.save();

    res.json({ message: 'Verification successful. Awaiting admin approval.' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/lawyer/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const lawyer = await Lawyer.findOne({ email });
    if (!lawyer) return res.status(404).json({ message: 'Lawyer not found' });

    const isMatch = await bcrypt.compare(password, lawyer.password);
    if (!isMatch) return res.status(400).json({ message: 'Invalid credentials' });
    if (!lawyer.isVerified) return res.status(400).json({ message: 'Please verify your account first' });
    if (!lawyer.isApproved) return res.status(400).json({ message: 'Account pending admin approval' });

    lawyer.lastLogin = new Date();
    await lawyer.save();

    const token = jwt.sign({ lawyerId: lawyer._id, role: 'lawyer', email: lawyer.email }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ message: 'Login successful', token, lawyer: { id: lawyer._id, fullName: lawyer.fullName, email: lawyer.email, specialization: lawyer.specialization, barCouncilNumber: lawyer.barCouncilNumber } });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ==================== ADMIN AUTHENTICATION ====================
app.post('/api/admin/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    const admin = await Admin.findOne({ username });
    if (!admin) return res.status(404).json({ message: 'Admin not found' });

    const isMatch = await bcrypt.compare(password, admin.password);
    if (!isMatch) return res.status(400).json({ message: 'Invalid credentials' });

    admin.lastLogin = new Date();
    await admin.save();

    const token = jwt.sign({ adminId: admin._id, role: 'admin', username: admin.username }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ message: 'Login successful', token });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ==================== ADMIN ROUTES ====================
app.get('/api/admin/users', authMiddleware, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ message: 'Admin access required' });
  const users = await User.find({}, { password: 0, emailOtp: 0, phoneOtp: 0 });
  res.json(users);
});

app.get('/api/admin/lawyers', authMiddleware, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ message: 'Admin access required' });
  const lawyers = await Lawyer.find({}, { password: 0, emailOtp: 0, phoneOtp: 0 });
  res.json(lawyers);
});

app.get('/api/admin/pending-lawyers', authMiddleware, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ message: 'Admin access required' });
  const lawyers = await Lawyer.find({ isApproved: false, isVerified: true });
  res.json(lawyers);
});

app.post('/api/admin/approve-lawyer/:id', authMiddleware, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ message: 'Admin access required' });
  const lawyer = await Lawyer.findById(req.params.id);
  if (!lawyer) return res.status(404).json({ message: 'Lawyer not found' });
  lawyer.isApproved = true;
  lawyer.accountStatus = 'active';
  await lawyer.save();
  res.json({ message: 'Lawyer approved' });
});

app.post('/api/admin/approve-deletion/:id', authMiddleware, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ message: 'Admin access required' });
  const { type } = req.body;
  if (type === 'user') await User.findByIdAndDelete(req.params.id);
  else await Lawyer.findByIdAndDelete(req.params.id);
  res.json({ message: 'Account deleted' });
});

// ==================== USER ROUTES ====================
app.get('/api/user/profile', authMiddleware, async (req, res) => {
  const user = await User.findById(req.user.userId, { password: 0, emailOtp: 0, phoneOtp: 0 });
  res.json(user);
});

app.put('/api/user/profile', authMiddleware, async (req, res) => {
  const { fullName, problemDescription, language } = req.body;
  const user = await User.findByIdAndUpdate(req.user.userId, { fullName, problemDescription, language }, { new: true });
  res.json(user);
});

app.post('/api/user/change-password-request', authMiddleware, async (req, res) => {
  const user = await User.findById(req.user.userId);
  const otp = generateOTP();
  user.emailOtp = otp;
  user.otpExpires = new Date(Date.now() + 10 * 60 * 1000);
  await user.save();
  console.log(`\n========== PASSWORD CHANGE OTP ==========`);
  console.log(`Email: ${user.email}`);
  console.log(`OTP: ${otp}`);
  console.log(`=========================================\n`);
  res.json({ message: 'OTP sent', otp });
});

app.post('/api/user/change-password-verify', authMiddleware, async (req, res) => {
  const { otp, newPassword } = req.body;
  const user = await User.findById(req.user.userId);
  if (user.emailOtp !== otp || user.otpExpires < new Date()) {
    return res.status(400).json({ message: 'Invalid or expired OTP' });
  }
  user.password = await bcrypt.hash(newPassword, 10);
  user.emailOtp = null;
  await user.save();
  res.json({ message: 'Password changed' });
});

app.post('/api/user/request-deletion', authMiddleware, async (req, res) => {
  const user = await User.findById(req.user.userId);
  user.deletionRequested = true;
  user.deletionRequestDate = new Date();
  await user.save();
  res.json({ message: 'Deletion request submitted' });
});

app.post('/api/user/consent', authMiddleware, async (req, res) => {
  const user = await User.findById(req.user.userId);
  user.consentGiven = true;
  user.consentDate = new Date();
  await user.save();
  res.json({ message: 'Consent recorded' });
});

app.get('/api/user/chat-history', authMiddleware, async (req, res) => {
  const user = await User.findById(req.user.userId);
  res.json(user.chatHistory || []);
});

// ==================== AI CONSULTATION ====================

// Helper function for retry logic
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// System prompt for legal AI assistant
const LEGAL_SYSTEM_PROMPT = `You are SamvidhanAI, India's sovereign AI legal assistant developed under the Digital India initiative. You are trained on Indian Constitution, Indian Penal Code (IPC), Code of Criminal Procedure (CrPC), Civil Procedure Code (CPC), and Supreme Court judgments.

**Your Role:**
- Provide accurate legal information based on Indian law
- Cite relevant sections, articles, and case laws when applicable
- Explain legal concepts in simple, understandable language
- Be available in both English and Hindi
- Always remind users that this is general guidance, not professional legal advice

**Guidelines:**
1. Always base responses on Indian legal framework
2. Cite specific sections of law (e.g., "Section 420 IPC", "Article 21 of the Constitution")
3. Reference relevant Supreme Court or High Court judgments when applicable
4. Provide step-by-step guidance for legal procedures
5. Be empathetic and professional
6. If the query is outside legal domain, politely redirect to legal assistance
7. For serious matters, recommend consulting a qualified lawyer

**Disclaimer:** Always include that this is AI-generated guidance and not a substitute for professional legal advice.`;

// Build comprehensive legal analysis prompt
function buildLegalPrompt(query, isPremium, mode, visualData, language = 'en') {
  const languageNote = language === 'hi' 
    ? '\n\n**CRITICAL LANGUAGE INSTRUCTION:** The user asked the question in Hindi. You MUST respond entirely in Hindi language using Devanagari script (हिंदी). Do not use English except for legal terms like case names or section numbers.'
    : '\n\n**CRITICAL LANGUAGE INSTRUCTION:** The user asked the question in English. Respond in clear English.';

  const premiumFeatures = isPremium ? `
**Premium Analysis Enabled:**
- Provide detailed case law citations with case names, years, and brief summaries
- Include relevant precedents from Supreme Court and High Courts
- Offer comprehensive legal analysis with multiple perspectives
- Reference specific sections with detailed explanations
- Provide actionable legal steps with timelines
- Include relevant forms or documents needed` : `
**Free Tier Response:**
- Provide general guidance without detailed case citations
- Keep responses concise but helpful
- Mention that Premium provides detailed case citations and lawyer access`;

  const visualContext = mode === 'visual' && visualData 
    ? `\n\n**Document Analysis Request:**
The user has uploaded a legal document/image for analysis. Please:
1. Identify the type of document
2. Highlight key legal terms and implications
3. Explain any obligations or rights mentioned
4. Flag any concerning clauses
5. Suggest next steps` : '';

  return `${LEGAL_SYSTEM_PROMPT}
${premiumFeatures}
${languageNote}
${visualContext}

**User Query:** ${query}

Provide a comprehensive legal response with the following structure:
1. **Summary** - Brief overview of the legal matter
2. **Relevant Laws** - Applicable sections, articles, and statutes
3. **Analysis** - Detailed legal analysis
4. **Recommendations** - Step-by-step guidance
5. **Case References** - Relevant judgments (if Premium)
6. **Important Timelines** - Limitation periods, deadlines
7. **Documents Needed** - Required paperwork
8. **Disclaimer** - Standard legal disclaimer

Format your response in a clear, readable manner with proper headings and bullet points.`;
}

// Generate AI response using Gemini with retry logic
async function generateAIResponse(query, isPremium, mode, visualData, language = 'en') {
  // If Gemini is not configured, return mock response
  if (!geminiModel) {
    console.log('⚠️ Gemini not configured, using mock response');
    return getMockResponse(query, isPremium, language);
  }

  const prompt = buildLegalPrompt(query, isPremium, mode, visualData, language);
  
  // Retry logic: 3 attempts with exponential backoff
  const MAX_RETRIES = 3;
  let lastError = null;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      console.log(`🔍 Gemini API attempt ${attempt}/${MAX_RETRIES} for query: "${query.substring(0, 50)}..."`);

      const result = await geminiModel.generateContent({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          maxOutputTokens: isPremium ? 4096 : 2048,
          temperature: 0.7,
          topP: 0.9,
        },
      });

      const response = result.response;
      const text = response.text();

      if (!text || text.trim() === '') {
        throw new Error('Empty response from Gemini');
      }

      console.log(`✅ Gemini response received on attempt ${attempt}`);
      return text;

    } catch (error) {
      lastError = error;
      console.error(`❌ Attempt ${attempt} failed:`, error.message);

      // If not the last attempt, wait before retrying
      if (attempt < MAX_RETRIES) {
        const delay = attempt * 1500; // 1.5s, 3s
        console.log(`⏳ Retrying in ${delay}ms...`);
        await sleep(delay);
      }
    }
  }

  // All retries failed
  console.error(`❌ All ${MAX_RETRIES} attempts failed. Using mock response.`);
  return getMockResponse(query, isPremium, language);
}

// Fallback mock response when Gemini is unavailable
function getMockResponse(query, isPremium, language = 'en') {
  if (language === 'hi') {
    if (isPremium) {
      return `**कानूनी विश्लेषण - सम्विधानAI**

आपके प्रश्न के संबंध में: "${query}"

**सारांश:**
यह मामला भारतीय कानूनी ढांचे के तहत आता है और इसके लिए विस्तृत विश्लेषण की आवश्यकता है।

**प्रासंगिक कानून:**
1. भारतीय संविधान के भाग III के तहत मौलिक अधिकार
2. संबंधित IPC, CrPC, या सिविल कानून की धाराएं
3. प्रासंगिक सुप्रीम कोर्ट के निर्णय

**अनुशंसित कदम:**
1. सभी प्रासंगिक तथ्यों और सबूतों का दस्तावेजीकरण करें
2. सहायक दस्तावेज़ एकत्र करें
3. कानूनी कार्रवाई की सीमा अवधि पर विचार करें
4. विस्तृत मार्गदर्शन के लिए योग्य वकील से परामर्श करें

**केस संदर्भ:**
- मेनका गांधी बनाम भारत संघ (1978)
- विशाखा बनाम राजस्थान राज्य (1997)
- के.एस. पुट्टस्वामी बनाम भारत संघ (2017)

⚠️ *अस्वीकरण: यह AI-जनित मार्गदर्शन है। विशिष्ट सलाह के लिए कृपया योग्य कानूनी पेशेवर से परामर्श करें।*`;
    } else {
      return `**कानूनी मार्गदर्शन - सम्विधानAI**

आपके प्रश्न के संबंध में: "${query}"

**अवलोकन:**
यह एक ऐसा मामला प्रतीत होता है जिसमें भारतीय कानून के तहत कानूनी अधिकार और उपचार शामिल हो सकते हैं।

**सामान्य सलाह:**
1. सभी प्रासंगिक तथ्यों और संचार का दस्तावेजीकरण करें
2. अपने मामले से संबंधित किसी भी सबूत को सुरक्षित रखें
3. कानूनी कार्रवाई के लिए सीमा अवधि का ध्यान रखें
4. पेशेवर कानूनी सलाह लेने पर विचार करें

**अगले कदम:**
विस्तृत केस लॉ उद्धरण, कानूनी पूर्वोदाहरण और सत्यापित वकीलों से जुड़ने के विकल्प के लिए, प्रीमियम में अपग्रेड करने पर विचार करें।

⚠️ *अस्वीकरण: यह AI-जनित मार्गदर्शन है और पेशेवर कानूनी सलाह का विकल्प नहीं है।*`;
    }
  }

  // English responses
  if (isPremium) {
    return `**Legal Analysis - SamvidhanAI**

Regarding your query: "${query}"

**Summary:**
This matter falls under the Indian legal framework and requires careful analysis of applicable laws and precedents.

**Relevant Legal Provisions:**
1. The Constitution of India provides fundamental rights under Part III that may be applicable
2. Specific acts like IPC, CrPC, or civil statutes may govern this matter
3. Various statutory provisions depending on the specific circumstances

**Detailed Analysis:**
Based on the nature of your query, this appears to involve legal rights and remedies that are protected under Indian law. The specific legal provisions would depend on the exact circumstances of your case.

**Recommended Steps:**
1. Document all relevant facts and evidence thoroughly
2. Gather and preserve all supporting documents
3. Note down important dates and timelines
4. Consider the limitation period for legal action
5. Consult with a qualified advocate for detailed guidance

**Case References:**
- Maneka Gandhi v. Union of India (1978) - Expanded interpretation of right to life and personal liberty under Article 21
- Vishaka v. State of Rajasthan (1997) - Guidelines for workplace safety and rights
- K.S. Puttaswamy v. Union of India (2017) - Right to privacy as fundamental right
- Kesavananda Bharati v. State of Kerala (1973) - Basic structure doctrine

**Important Timelines:**
- Civil matters: Generally 3 years limitation period
- Criminal complaints: Varies based on offense severity
- Constitutional remedies: No strict limitation but promptness advised

**Documents You May Need:**
- Identity proof and address proof
- Relevant contracts, agreements, or communications
- Evidence supporting your claim
- Previous legal notices or correspondence

⚠️ *Disclaimer: This is AI-generated legal guidance based on general principles of Indian law. For specific legal advice tailored to your situation, please consult a qualified legal professional. SamvidhanAI does not create an attorney-client relationship.*`;
  } else {
    return `**Legal Guidance - SamvidhanAI**

Regarding your query: "${query}"

**Overview:**
This appears to be a matter that may involve legal rights and remedies under Indian law. The specific provisions would depend on the exact nature and circumstances of your situation.

**General Advice:**
1. Document all relevant facts and communications carefully
2. Preserve any evidence related to your matter
3. Be aware of limitation periods for legal actions
4. Consider seeking professional legal advice for complex matters

**Key Points to Remember:**
- Indian law provides various remedies depending on the nature of the dispute
- Timely action is important in legal matters
- Documentation is crucial for any legal proceeding

**Next Steps:**
For detailed case law citations, comprehensive legal analysis, legal precedents from Supreme Court and High Courts, and the option to connect with verified lawyers, consider upgrading to Premium.

⚠️ *Disclaimer: This is AI-generated general guidance and not a substitute for professional legal advice. For matters requiring legal action, please consult a qualified lawyer.*`;
  }
}

// Auto-detect language from query text
function detectLanguage(text) {
  if (!text || typeof text !== 'string') return 'en';
  
  // Devanagari Unicode range: \u0900-\u097F (Hindi script)
  const hindiChars = (text.match(/[\u0900-\u097F]/g) || []).length;
  const totalChars = text.replace(/\s/g, '').length;
  
  // If more than 30% Hindi characters (Devanagari script), it's Hindi
  if (totalChars > 0 && (hindiChars / totalChars) > 0.3) {
    return 'hi';
  }
  
  // If ANY Devanagari character is present, it's Hindi
  if (hindiChars > 0) {
    return 'hi';
  }
  
  // Default to English for queries without Devanagari script
  return 'en';
}

// Extract citations from AI response
function extractCitations(response) {
  const citations = [];
  
  // Match case citations like "Name v. Name (Year)"
  const casePattern = /([A-Z][a-zA-Z\s]+v\.\s+[A-Z][a-zA-Z\s]+\(\d{4}\))/g;
  const cases = response.match(casePattern) || [];
  citations.push(...cases);

  // Match section references like "Section 420 IPC"
  const sectionPattern = /Section\s+\d+[A-Z]?\s+(?:of\s+)?(?:IPC|CrPC|CPC|IT Act|Constitution)/gi;
  const sections = response.match(sectionPattern) || [];
  citations.push(...sections);

  // Match Article references like "Article 21"
  const articlePattern = /Article\s+\d+[A-Z]?\s+(?:of\s+)?(?:the\s+)?Constitution/gi;
  const articles = response.match(articlePattern) || [];
  citations.push(...articles);

  return [...new Set(citations)].slice(0, 10); // Return unique citations, max 10
}

app.post('/api/consultation', authMiddleware, async (req, res) => {
  try {
    const { query, mode, visualData, language } = req.body;
    const user = await User.findById(req.user.userId);

    if (!query || !query.trim()) {
      return res.status(400).json({ message: 'Query is required' });
    }

    console.log(`\n========== NEW CONSULTATION ==========`);
    console.log(`User: ${user.email}`);
    console.log(`Premium: ${user.isPremium}`);
    console.log(`Mode: ${mode || 'text'}`);
    console.log(`Query: ${query.substring(0, 100)}...`);
    console.log(`======================================\n`);

    // Auto-detect language from query text
    const detectedLanguage = detectLanguage(query);
    console.log(`🌐 Auto-detected language: ${detectedLanguage === 'hi' ? 'Hindi' : 'English'}`);

    // Generate AI response with retry logic
    const aiResponse = await generateAIResponse(query, user.isPremium, mode, visualData, detectedLanguage);
    
    // Extract citations from response (for premium users)
    const citations = user.isPremium ? extractCitations(aiResponse) : [];

    // Save consultation
    const consultation = new Consultation({ 
      userId: req.user.userId, 
      query, 
      mode: mode || 'text', 
      visualData,
      aiResponse,
      citations,
      isPremium: user.isPremium 
    });
    await consultation.save();

    // Add to user's chat history
    user.chatHistory.push({ 
      query, 
      response: aiResponse, 
      mode: mode || 'text', 
      isPremium: user.isPremium, 
      citations,
      timestamp: new Date()
    });
    await user.save();

    console.log(`✅ Consultation saved. Citations found: ${citations.length}`);

    res.json({ 
      success: true,
      response: aiResponse, 
      citations: user.isPremium ? citations : [], 
      isPremium: user.isPremium,
      language: detectedLanguage
    });
  } catch (error) {
    console.error('❌ Consultation error:', error);
    res.status(500).json({ 
      success: false,
      message: 'Failed to process consultation',
      error: error.message 
    });
  }
});

// ==================== PREMIUM & PAYMENT ====================
app.post('/api/user/upgrade-premium', authMiddleware, async (req, res) => {
  const user = await User.findById(req.user.userId);
  user.isPremium = true;
  user.premiumExpiry = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
  await user.save();

  await Payment.create({ userId: req.user.userId, type: 'premium', amount: 2999, status: 'completed', transactionId: 'TXN' + Date.now() });

  res.json({ message: 'Upgraded to premium', isPremium: true });
});

app.post('/api/user/remove-ads', authMiddleware, async (req, res) => {
  const user = await User.findById(req.user.userId);
  user.adsRemoved = true;
  await user.save();

  await Payment.create({ userId: req.user.userId, type: 'ads_removal', amount: 199, status: 'completed', transactionId: 'TXN' + Date.now() });

  res.json({ message: 'Ads removed' });
});

// ==================== LAWYER ROUTES ====================
app.get('/api/lawyers', authMiddleware, async (req, res) => {
  const lawyers = await Lawyer.find({ isApproved: true }, { password: 0, emailOtp: 0, phoneOtp: 0 });
  res.json(lawyers);
});

app.get('/api/lawyer/profile', authMiddleware, async (req, res) => {
  const lawyer = await Lawyer.findById(req.user.lawyerId, { password: 0, emailOtp: 0, phoneOtp: 0 });
  res.json(lawyer);
});

app.put('/api/lawyer/profile', authMiddleware, async (req, res) => {
  const updates = req.body;
  const lawyer = await Lawyer.findByIdAndUpdate(req.user.lawyerId, updates, { new: true });
  res.json(lawyer);
});

app.get('/api/lawyer/messages', authMiddleware, async (req, res) => {
  const lawyer = await Lawyer.findById(req.user.lawyerId);
  res.json(lawyer.messages || []);
});

app.post('/api/lawyer/reply', authMiddleware, async (req, res) => {
  const { userId, message } = req.body;
  const lawyer = await Lawyer.findById(req.user.lawyerId);
  const msg = { userId, reply: message, timestamp: new Date(), isRead: false };
  lawyer.messages.push(msg);
  await lawyer.save();
  // Notify user via socket
  io.to(`user_${userId}`).emit('newMessage', { sender: 'lawyer', content: message, timestamp: msg.timestamp });
  res.json({ message: 'Reply sent' });
});

// ==================== ADS ====================
app.get('/api/ads', async (req, res) => {
  const ads = await Ad.find({ isActive: true });
  res.json(ads);
});

// ==================== CONTACT FORM ====================
app.post('/api/contact', async (req, res) => {
  try {
    const { name, email, subject, message } = req.body;
    // Send email to company
    await transporter.sendMail({
      from: `"SamvidhanAI Contact" <${process.env.SMTP_USER}>`,
      to: process.env.COMPANY_EMAIL || 'support@samvidhanai.gov.in',
      subject: `Contact Form: ${subject}`,
      text: `Name: ${name}\nEmail: ${email}\nMessage: ${message}`,
      html: `<p><strong>Name:</strong> ${name}</p><p><strong>Email:</strong> ${email}</p><p><strong>Message:</strong> ${message}</p>`
    });
    res.json({ message: 'Message sent successfully' });
  } catch (error) {
    console.error('Contact email error:', error);
    res.status(500).json({ message: 'Failed to send message' });
  }
});

// ==================== START SERVER ====================
const startServer = async () => {
  try {
    await connectDB();
    await initializeAdmin();
    await initializeAds();

    server.listen(PORT, () => {
      console.log(`\n=================================`);
      console.log(`  SamvidhanAI Server Running`);
      console.log(`  Port: ${PORT}`);
      console.log(`  URL: http://localhost:${PORT}`);
      console.log(`=================================\n`);
    });
  } catch (error) {
    console.error('Server startup error:', error);
  }
};

startServer();