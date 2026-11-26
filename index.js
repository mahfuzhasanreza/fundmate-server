const express = require('express');
const cors = require('cors');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const { Server } = require('socket.io');
require('dotenv').config();
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const bcrypt = require('bcrypt');
const app = express();
const port = process.env.PORT || 5000;
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST', 'DELETE', 'PUT', 'PATCH', 'OPTIONS']
  }
});

// middleware
app.use(cors());
app.use(express.json());
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

const roundTo2 = (num) => Number.isFinite(num) ? Number(num.toFixed(2)) : 0;
const getAuthEmail = (req) => (req.user && req.user.email ? req.user.email : null);

const addMonths = (date, months) => {
  const d = new Date(date);
  const day = d.getDate();
  d.setMonth(d.getMonth() + months);
  if (d.getDate() < day) {
    d.setDate(0);
  }
  return d;
};

const buildRepaymentPlan = ({ principal, annualRate, tenureMonths, startDate }) => {
  if (!Number.isFinite(principal) || !Number.isFinite(annualRate) || !Number.isFinite(tenureMonths) || tenureMonths <= 0) {
    return [];
  }
  const monthlyRate = annualRate / 100 / 12;
  const payment = monthlyRate > 0
    ? (principal * monthlyRate * Math.pow(1 + monthlyRate, tenureMonths)) / (Math.pow(1 + monthlyRate, tenureMonths) - 1)
    : principal / tenureMonths;
  const roundedPayment = roundTo2(payment);
  const baseDate = startDate ? new Date(startDate) : new Date();

  return Array.from({ length: tenureMonths }, (_, i) => ({
    id: i + 1,
    amount: roundedPayment,
    dueDate: addMonths(baseDate, i + 1).toISOString(),
    status: 'pending',
    paidDate: null,
    receiptUrl: '',
    receiptName: ''
  }));
};

const loanAttachmentsStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadDir = path.join(__dirname, 'uploads', 'loan-attachments', 'tmp');
    fs.mkdirSync(uploadDir, { recursive: true });
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}_${safeName}`);
  }
});

const loanAttachmentsUpload = multer({
  storage: loanAttachmentsStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['application/pdf', 'image/jpeg', 'image/png'];
    if (!allowed.includes(file.mimetype)) {
      return cb(new Error('Only PDF, JPG, and PNG files are allowed'));
    }
    cb(null, true);
  }
});

const agreementUploadStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const { agreementId } = req.params;
    const safeAgreementId = ObjectId.isValid(agreementId) ? agreementId : 'unknown';
    const uploadDir = path.join(__dirname, 'uploads', 'agreements', safeAgreementId);
    fs.mkdirSync(uploadDir, { recursive: true });
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}_${safeName}`);
  }
});

const agreementUpload = multer({ storage: agreementUploadStorage });

const receiptUploadStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const { agreementId } = req.params;
    const safeAgreementId = ObjectId.isValid(agreementId) ? agreementId : 'unknown';
    const uploadDir = path.join(__dirname, 'uploads', 'agreements', safeAgreementId, 'receipts');
    fs.mkdirSync(uploadDir, { recursive: true });
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}_${safeName}`);
  }
});

const receiptUpload = multer({
  storage: receiptUploadStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['application/pdf', 'image/jpeg', 'image/png'];
    if (!allowed.includes(file.mimetype)) {
      return cb(new Error('Only PDF, JPG, and PNG files are allowed'));
    }
    cb(null, true);
  }
});

const agreementDocsStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const { agreementId } = req.params;
    const safeAgreementId = ObjectId.isValid(agreementId) ? agreementId : 'unknown';
    const uploadDir = path.join(__dirname, 'uploads', 'agreements', safeAgreementId, 'documents');
    fs.mkdirSync(uploadDir, { recursive: true });
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}_${safeName}`);
  }
});

const agreementDocsUpload = multer({
  storage: agreementDocsStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = [
      'application/pdf',
      'image/jpeg',
      'image/png',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ];
    if (!allowed.includes(file.mimetype)) {
      return cb(new Error('Only PDF, JPG, PNG, DOC, and DOCX files are allowed'));
    }
    cb(null, true);
  }
});

// db connection
const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.nz6fjje.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  }
});

let database;
let diseaseCollection;
let usersCollection;
let loanRequestsCollection;
let campaignsCollection;
let offersCollection;
let loanAgreementsCollection;
let donationsCollection;

async function run() {
  try {
    console.log("Connected to MongoDB successfully!");
    database = client.db("fundMateDB");
    usersCollection = database.collection("users");
    loanRequestsCollection = database.collection("loanRequests");
    campaignsCollection = database.collection("campaigns");
    offersCollection = database.collection("offers");
    loanAgreementsCollection = database.collection("loanAgreements");
    donationsCollection = database.collection("donations");
  } catch (error) {
    console.error("MongoDB connection error:", error);
    process.exit(1);
  }
}

run().catch(console.dir);

app.get('/', (req, res) => {
  res.send('FundMate Server is running!');
});

io.on('connection', (socket) => {
  socket.on('agreement:join', ({ agreementId }) => {
    if (!agreementId || !ObjectId.isValid(agreementId)) return;
    socket.join(`agreement:${agreementId}`);
  });

  socket.on('agreement:message', async (payload = {}) => {
    try {
      const { agreementId, message } = payload || {};
      if (!agreementId || !ObjectId.isValid(agreementId)) return;
      if (!message || typeof message !== 'object') return;

      let sender =
        message.sender ||
        message.senderRole ||
        message.role ||
        payload.senderRole ||
        payload.role ||
        '';

      let content =
        message.message ||
        message.text ||
        message.content ||
        '';
      if (!content && typeof payload.text === 'string') {
        content = payload.text;
      }

      if (!sender && typeof payload.senderEmail === 'string') {
        const agreementForSender = await loanAgreementsCollection.findOne({
          _id: new ObjectId(agreementId)
        });
        const borrowerEmail =
          agreementForSender && agreementForSender.borrower && agreementForSender.borrower.email
            ? agreementForSender.borrower.email
            : '';
        const lenderEmail =
          agreementForSender && agreementForSender.lender && agreementForSender.lender.email
            ? agreementForSender.lender.email
            : '';
        if (borrowerEmail && payload.senderEmail === borrowerEmail) {
          sender = 'borrower';
        } else if (lenderEmail && payload.senderEmail === lenderEmail) {
          sender = 'lender';
        }
      }

      const timestamp =
        message.timestamp ||
        message.createdAt ||
        message.updatedAt ||
        new Date().toISOString();

      const sanitizedMessage = {
        id: String(message.id || message._id || new ObjectId()),
        sender,
        message: content,
        timestamp,
        attachments: Array.isArray(message.attachments) ? message.attachments : []
      };

      await loanAgreementsCollection.updateOne(
        { _id: new ObjectId(agreementId) },
        { $push: { messages: sanitizedMessage } }
      );

      io.to(`agreement:${agreementId}`).emit('agreement:message', {
        agreementId,
        message: sanitizedMessage
      });
    } catch (error) {
      console.error('Error saving agreement message:', error);
    }
  });

  socket.on('agreement:leave', ({ agreementId }) => {
    if (!agreementId || !ObjectId.isValid(agreementId)) return;
    socket.leave(`agreement:${agreementId}`);
  });
});

// API endpoints

// Register endpoint
app.post('/api/register', async (req, res) => {
  try {
    const { fullName, Email, Phone, Password } = req.body;

    // Validate required fields
    if (!fullName || !Email || !Phone || !Password) {
      return res.status(400).json({ 
        success: false, 
        message: 'All fields are required' 
      });
    }

    // Check if user already exists
    const existingUser = await usersCollection.findOne({ Email });
    if (existingUser) {
      return res.status(409).json({ 
        success: false, 
        message: 'User already exists with this email' 
      });
    }

    // Hash the password
    const saltRounds = 10;
    const hashedPassword = await bcrypt.hash(Password, saltRounds);

    // Create new user
    const newUser = {
      fullName,
      Email,
      Phone,
      Password: hashedPassword,
      createdAt: new Date()
    };

    const result = await usersCollection.insertOne(newUser);

    res.status(201).json({
      success: true,
      message: 'User registered successfully',
      userId: result.insertedId
    });

  } catch (error) {
    console.error('Registration error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error during registration' 
    });
  }
});

// Login endpoint
app.post('/api/login', async (req, res) => {
  try {
    const { Email, Password } = req.body;

    // Validate required fields
    if (!Email || !Password) {
      return res.status(400).json({ 
        success: false, 
        message: 'Email and Password are required' 
      });
    }

    // Find user by email
    const user = await usersCollection.findOne({ Email });
    
    if (!user) {
      return res.status(401).json({ 
        success: false, 
        message: 'Invalid email or password' 
      });
    }

    // Compare hashed password
    const isPasswordValid = await bcrypt.compare(Password, user.Password);
    
    if (!isPasswordValid) {
      return res.status(401).json({ 
        success: false, 
        message: 'Invalid email or password' 
      });
    }

    // Login successful
    res.status(200).json({
      success: true,
      message: 'Login successful',
      user: {
        id: user._id,
        fullName: user.fullName,
        Email: user.Email,
        Phone: user.Phone
      }
    });

  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error during login' 
    });
  }
});

// Admin login (credentials come from ADMIN_EMAIL / ADMIN_PASSWORD env vars)
const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(sha256(a), sha256(b));

app.post('/api/admin/login', (req, res) => {
  const adminEmail = process.env.ADMIN_EMAIL;
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminEmail || !adminPassword) {
    return res.status(503).json({
      success: false,
      message: 'Admin login is not configured on the server'
    });
  }

  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({
      success: false,
      message: 'Email and password are required'
    });
  }

  const emailOk = safeEqual(String(email).trim().toLowerCase(), adminEmail.trim().toLowerCase());
  const passwordOk = safeEqual(password, adminPassword);
  if (!emailOk || !passwordOk) {
    return res.status(401).json({
      success: false,
      message: 'Invalid admin email or password'
    });
  }

  res.status(200).json({
    success: true,
    data: {
      email: adminEmail,
      name: process.env.ADMIN_NAME || 'Admin',
      role: 'admin'
    }
  });
});

const SSLCommerzPayment = require('sslcommerz-lts')
const store_id = process.env.STORE_ID;
const store_passwd = process.env.STORE_PASS;
const is_live = false //true for live, false for sandbox



//sslcommerz init
app.get('/init', (req, res) => {
    const campaignId = req.query && req.query.campaignId ? req.query.campaignId : '';
    const data = {
        total_amount: 100,
        currency: 'BDT',
        tran_id: 'REF123', // use unique tran_id for each api call
        success_url: `http://localhost:3000/campaign/${campaignId}`,
        fail_url:    `http://localhost:3000/campaign/${campaignId}`,
        cancel_url:  `http://localhost:3000/campaign/${campaignId}`,
        shipping_method: 'Courier',
        product_name: 'Computer.',
        product_category: 'Electronic',
        product_profile: 'general',
        value_a: campaignId,
        cus_name: 'Customer Name',
        cus_email: 'customer@example.com',
        cus_add1: 'Dhaka',
        cus_add2: 'Dhaka',
        cus_city: 'Dhaka',
        cus_state: 'Dhaka',
        cus_postcode: '1000',
        cus_country: 'Bangladesh',
        cus_phone: '01711111111',
        cus_fax: '01711111111',
        ship_name: 'Customer Name',
        ship_add1: 'Dhaka',
        ship_add2: 'Dhaka',
        ship_city: 'Dhaka',
        ship_state: 'Dhaka',
        ship_postcode: 1000,
        ship_country: 'Bangladesh',
    };
    const sslcz = new SSLCommerzPayment(store_id, store_passwd, is_live)
    sslcz.init(data).then(apiResponse => {
        // Redirect the user to payment gateway
        let GatewayPageURL = apiResponse.GatewayPageURL
        res.redirect(GatewayPageURL)
        console.log('Redirecting to: ', GatewayPageURL)
    });
})


//sslcommerz validation 

app.get('/validate', (req, res) => {
    const data = {
        val_id:ADGAHHGDAKJ456454 //that you go from sslcommerz response
    };
    const sslcz = new SSLCommerzPayment(store_id, store_passwd, is_live)
    sslcz.validate(data).then(data => {
        //process the response that got from sslcommerz 
       // https://developer.sslcommerz.com/doc/v4/#order-validation-api
    });
}) 






app.get('/', (req, res) => {
  res.send('FundMate API running');
});

// Create loan request endpoint
app.post('/api/loan-requests', loanAttachmentsUpload.array('attachments', 5), async (req, res) => {
  try {
    const { 
      loanTitle, 
      loanAmount, 
      purpose, 
      preferredTenure, 
      interestRate,
      repaymentSchedule,
      collateralNotes,
      userEmail,
      borrowerName,
      borrowerAvatar,
      borrowerLocation
    } = req.body;

    // Validate required fields
    if (!loanTitle || !loanAmount || !purpose || !preferredTenure || !repaymentSchedule || !userEmail || interestRate === undefined) {
      return res.status(400).json({ 
        success: false, 
        message: 'Loan Title, Loan Amount, Purpose, Preferred Tenure, Interest Rate, Repayment Schedule, and User Email are required' 
      });
    }

    // Validate loan amount is a number
    if (isNaN(loanAmount) || loanAmount <= 0) {
      return res.status(400).json({ 
        success: false, 
        message: 'Loan Amount must be a positive number' 
      });
    }

    if (isNaN(interestRate) || Number(interestRate) < 0) {
      return res.status(400).json({
        success: false,
        message: 'Interest Rate must be a non-negative number'
      });
    }

    // Create new loan request
    const newLoanRequest = {
      loanTitle,
      loanAmount: parseFloat(loanAmount),
      purpose,
      preferredTenure,
      interestRate: Number(interestRate),
      repaymentSchedule,
      collateralNotes: collateralNotes || '',
      userEmail: userEmail || '',
      borrowerName: borrowerName || '',
      borrowerAvatar: borrowerAvatar || '',
      borrowerLocation: borrowerLocation || '',
      status: 'pending',
      createdAt: new Date()
    };

    const result = await loanRequestsCollection.insertOne(newLoanRequest);

    const attachments = Array.isArray(req.files) ? req.files : [];
    let attachmentMeta = [];

    if (attachments.length) {
      const loanId = String(result.insertedId);
      const targetDir = path.join(__dirname, 'uploads', 'loan-attachments', loanId);
      fs.mkdirSync(targetDir, { recursive: true });

      attachmentMeta = attachments.map((file) => {
        const finalName = file.filename;
        const finalPath = path.join(targetDir, finalName);
        fs.renameSync(file.path, finalPath);
        const url = `${req.protocol}://${req.get('host')}/uploads/loan-attachments/${loanId}/${finalName}`;
        return {
          name: file.originalname,
          url,
          type: file.mimetype,
          size: file.size
        };
      });

      await loanRequestsCollection.updateOne(
        { _id: result.insertedId },
        { $set: { attachments: attachmentMeta } }
      );
    }

    res.status(201).json({
      success: true,
      data: {
        _id: result.insertedId,
        attachments: attachmentMeta
      }
    });

  } catch (error) {
    console.error('Loan request error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error while submitting loan request' 
    });
  }
});

// Get all loan requests endpoint
app.get('/api/loan-requests', async (req, res) => {
  try {
    const { userEmail, status } = req.query;
    
    // Build query filter
    let query = {};
    if (userEmail) {
      if (typeof userEmail !== 'string' || !userEmail.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Invalid userEmail'
        });
      }
      query.userEmail = userEmail;
    }
    if (status) {
      if (typeof status !== 'string' || !status.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Invalid status'
        });
      }
      query.status = status;
    }

    const hasFilters = Boolean(userEmail || status);
    if (!hasFilters) {
      query.status = { $nin: ['accepted', 'funded', 'closed'] };
      query.acceptedOfferId = { $exists: false };
      query.agreementId = { $exists: false };
    }

    const loanRequests = await loanRequestsCollection
      .find(query)
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json(loanRequests);

  } catch (error) {
    console.error('Error fetching loan requests:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error while fetching loan requests' 
    });
  }
});

// Get single loan request by ID
app.get('/api/loan-requests/:id', async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ 
        success: false, 
        message: 'Invalid loan request ID' 
      });
    }

    const loanRequest = await loanRequestsCollection.findOne({ 
      _id: new ObjectId(id) 
    });

    if (!loanRequest) {
      return res.status(404).json({ 
        success: false, 
        message: 'Loan request not found' 
      });
    }

    const borrowerEmail = loanRequest.userEmail || '';
    let totalBorrowed = 0;
    let successfulLoans = 0;
    let memberSince = 'N/A';

    if (borrowerEmail) {
      const borrowerLoanIds = await loanRequestsCollection
        .find({ userEmail: borrowerEmail }, { projection: { _id: 1 } })
        .toArray();
      const loanRequestIds = borrowerLoanIds.map((doc) => doc._id);

      const agreements = await loanAgreementsCollection
        .find({
          $or: [
            { 'borrower.email': borrowerEmail },
            ...(loanRequestIds.length ? [{ loanRequestId: { $in: loanRequestIds } }] : [])
          ]
        })
        .toArray();

      const uniqueAgreements = new Map();
      agreements.forEach((agreement) => {
        if (agreement && agreement._id) {
          uniqueAgreements.set(String(agreement._id), agreement);
        }
      });
      const agreementList = Array.from(uniqueAgreements.values());

      totalBorrowed = agreementList.reduce((sum, agreement) => {
        const acceptedAmount = agreement && agreement.loan ? Number(agreement.loan.acceptedAmount) : 0;
        return sum + (Number.isFinite(acceptedAmount) ? acceptedAmount : 0);
      }, 0);

      successfulLoans = agreementList.filter((agreement) => agreement.status === 'completed').length;

      const userRecord = await usersCollection.findOne({ Email: borrowerEmail });
      if (userRecord && userRecord.createdAt) {
        memberSince = userRecord.createdAt;
      }
    }

    res.status(200).json({
      success: true,
      data: {
        ...loanRequest,
        borrower: {
          name: loanRequest.borrowerName || '',
          avatar: loanRequest.borrowerAvatar || '',
          location: loanRequest.borrowerLocation || '',
          totalBorrowed,
          successfulLoans,
          memberSince
        }
      }
    });

  } catch (error) {
    console.error('Error fetching loan request:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error while fetching loan request' 
    });
  }
});

// Get all offers (optionally filtered by lender email)
app.get('/api/offers', async (req, res) => {
  try {
    const { lenderEmail } = req.query;

    let query = {};
    if (lenderEmail) {
      if (typeof lenderEmail !== 'string' || !lenderEmail.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Invalid lenderEmail'
        });
      }
      query.lenderEmail = lenderEmail;
    }

    const offers = await offersCollection
      .find(query)
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({
      success: true,
      data: offers
    });
  } catch (error) {
    console.error('Error fetching offers:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching offers'
    });
  }
});

// Accept an offer and create a loan agreement
app.post('/api/loan-requests/:loanId/offers/:offerId/accept', async (req, res) => {
  try {
    const { loanId, offerId } = req.params;

    if (!ObjectId.isValid(loanId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid loan request ID'
      });
    }

    if (!ObjectId.isValid(offerId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid offer ID'
      });
    }

    const loanRequest = await loanRequestsCollection.findOne({
      _id: new ObjectId(loanId)
    });

    if (!loanRequest) {
      return res.status(404).json({
        success: false,
        message: 'Loan request not found'
      });
    }

    const offer = await offersCollection.findOne({
      _id: new ObjectId(offerId),
      loanRequestId: new ObjectId(loanId)
    });

    if (!offer) {
      return res.status(404).json({
        success: false,
        message: 'Offer not found'
      });
    }

    if (offer.status !== 'pending') {
      return res.status(409).json({
        success: false,
        message: 'Offer already processed'
      });
    }

    const principal = Number(offer.amount);
    const tenure = Number(offer.tenureMonths);
    const annualRate = Number(offer.interestRate);
    const monthlyRate = annualRate / 100 / 12;
    const monthlyPayment = monthlyRate > 0
      ? (principal * monthlyRate * Math.pow(1 + monthlyRate, tenure)) / (Math.pow(1 + monthlyRate, tenure) - 1)
      : principal / tenure;

    const repaymentPlan = buildRepaymentPlan({
      principal,
      annualRate,
      tenureMonths: tenure,
      startDate: new Date()
    });

    const newAgreement = {
      loanRequestId: new ObjectId(loanId),
      offerId: new ObjectId(offerId),
      status: 'active',
      createdAt: new Date(),
      messages: [],
      documents: [],
      repaymentPlan,
      loan: {
        originalAmount: Number(loanRequest.loanAmount || principal),
        acceptedAmount: principal,
        interestRate: annualRate,
        purpose: loanRequest.purpose || '',
        tenure,
        monthlyPayment: roundTo2(monthlyPayment)
      },
      borrower: {
        name: loanRequest.userName || loanRequest.fullName || '',
        email: loanRequest.userEmail || ''
      },
      lender: {
        name: offer.lenderName || '',
        email: offer.lenderEmail || ''
      }
    };

    const agreementResult = await loanAgreementsCollection.insertOne(newAgreement);

    await offersCollection.updateOne(
      { _id: new ObjectId(offerId) },
      { $set: { status: 'accepted', agreementId: agreementResult.insertedId } }
    );

    await offersCollection.updateMany(
      {
        loanRequestId: new ObjectId(loanId),
        _id: { $ne: new ObjectId(offerId) },
        status: 'pending'
      },
      { $set: { status: 'rejected' } }
    );

    await loanRequestsCollection.updateOne(
      { _id: new ObjectId(loanId) },
      {
        $set: {
          status: 'accepted',
          acceptedOfferId: new ObjectId(offerId),
          agreementId: agreementResult.insertedId
        }
      }
    );

    res.status(200).json({
      success: true,
      data: { agreementId: agreementResult.insertedId }
    });
  } catch (error) {
    console.error('Error accepting offer:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while accepting offer'
    });
  }
});

// List all loan agreements (admin)
app.get('/api/loan-agreements', async (req, res) => {
  try {
    const agreements = await loanAgreementsCollection
      .find({}, { projection: { messages: 0, documents: 0 } })
      .sort({ createdAt: -1 })
      .toArray();
    res.status(200).json({ success: true, data: agreements });
  } catch (error) {
    console.error('Error fetching loan agreements:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching loan agreements'
    });
  }
});

// Get loan agreement by ID
app.get('/api/loan-agreements/:agreementId', async (req, res) => {
  try {
    const { agreementId } = req.params;

    if (!ObjectId.isValid(agreementId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid agreement ID'
      });
    }

    const agreement = await loanAgreementsCollection.findOne({
      _id: new ObjectId(agreementId)
    });

    if (!agreement) {
      return res.status(404).json({
        success: false,
        message: 'Agreement not found'
      });
    }

    let borrower = null;
    if (agreement.loanRequestId) {
      const loanRequest = await loanRequestsCollection.findOne({
        _id: new ObjectId(agreement.loanRequestId)
      });

      if (loanRequest) {
        const email = loanRequest.userEmail || '';
        const emailPrefix = email.includes('@') ? email.split('@')[0] : email;
        borrower = {
          name: loanRequest.borrowerName || loanRequest.userName || emailPrefix || '',
          email,
          avatar: loanRequest.borrowerAvatar || '',
          location: loanRequest.borrowerLocation || ''
        };
      }
    }

    if (!borrower) {
      borrower = {
        name: agreement.borrower && agreement.borrower.name ? agreement.borrower.name : '',
        email: agreement.borrower && agreement.borrower.email ? agreement.borrower.email : '',
        avatar: agreement.borrower && agreement.borrower.avatar ? agreement.borrower.avatar : '',
        location: agreement.borrower && agreement.borrower.location ? agreement.borrower.location : ''
      };
    }

    const lender = {
      name: agreement.lender && agreement.lender.name ? agreement.lender.name : '',
      email: agreement.lender && agreement.lender.email ? agreement.lender.email : ''
    };

    const messages = Array.isArray(agreement.messages)
      ? agreement.messages.map((msg) => ({
          id: String(msg.id || msg._id || new ObjectId()),
          sender: msg.sender || msg.senderRole || msg.role || '',
          message: msg.message || msg.text || msg.content || '',
          timestamp: msg.timestamp || msg.createdAt || msg.updatedAt || '',
          attachments: Array.isArray(msg.attachments) ? msg.attachments : []
        }))
      : [];

    res.status(200).json({
      success: true,
      data: {
        ...agreement,
        borrower,
        lender,
        messages,
        documents: Array.isArray(agreement.documents)
          ? agreement.documents.map((doc) => ({
              ...doc,
              deleteRequests: doc.deleteRequests || { borrower: false, lender: false }
            }))
          : []
      }
    });
  } catch (error) {
    console.error('Error fetching agreement:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching agreement'
    });
  }
});

// Mark repayment plan item as paid
app.post('/api/loan-agreements/:agreementId/payments/:paymentId/mark-paid', async (req, res) => {
  try {
    const { agreementId, paymentId } = req.params;

    if (!ObjectId.isValid(agreementId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid agreement ID'
      });
    }

    if (!paymentId || typeof paymentId !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Invalid payment ID'
      });
    }

    const agreement = await loanAgreementsCollection.findOne({
      _id: new ObjectId(agreementId)
    });

    if (!agreement) {
      return res.status(404).json({
        success: false,
        message: 'Agreement not found'
      });
    }

    let repaymentPlan = Array.isArray(agreement.repaymentPlan) ? agreement.repaymentPlan : [];
    if (!repaymentPlan.length && agreement.loan) {
      repaymentPlan = buildRepaymentPlan({
        principal: Number(agreement.loan.acceptedAmount),
        annualRate: Number(agreement.loan.interestRate),
        tenureMonths: Number(agreement.loan.tenure),
        startDate: agreement.createdAt || new Date()
      });
      if (repaymentPlan.length) {
        await loanAgreementsCollection.updateOne(
          { _id: new ObjectId(agreementId) },
          { $set: { repaymentPlan } }
        );
      }
    }
    const paymentIdNumber = Number(paymentId);
    if (!Number.isFinite(paymentIdNumber)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid payment ID'
      });
    }
    const index = repaymentPlan.findIndex((item) => Number(item.id) === paymentIdNumber);

    if (index === -1) {
      return res.status(404).json({
        success: false,
        message: 'Payment not found'
      });
    }

    repaymentPlan[index] = {
      ...repaymentPlan[index],
      status: 'paid',
      paidDate: new Date().toISOString()
    };

    await loanAgreementsCollection.updateOne(
      { _id: new ObjectId(agreementId) },
      { $set: { repaymentPlan } }
    );

    res.status(200).json({
      success: true,
      data: { repaymentPlan }
    });
  } catch (error) {
    console.error('Error marking payment as paid:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while marking payment as paid'
    });
  }
});

// Upload payment receipt
app.post('/api/loan-agreements/:agreementId/payments/:paymentId/receipt', receiptUpload.single('file'), async (req, res) => {
  try {
    const { agreementId, paymentId } = req.params;

    if (!ObjectId.isValid(agreementId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid agreement ID'
      });
    }

    if (!paymentId || typeof paymentId !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Invalid payment ID'
      });
    }

    const agreement = await loanAgreementsCollection.findOne({
      _id: new ObjectId(agreementId)
    });

    if (!agreement) {
      return res.status(404).json({
        success: false,
        message: 'Agreement not found'
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'File is required'
      });
    }

    let repaymentPlan = Array.isArray(agreement.repaymentPlan) ? agreement.repaymentPlan : [];
    if (!repaymentPlan.length && agreement.loan) {
      repaymentPlan = buildRepaymentPlan({
        principal: Number(agreement.loan.acceptedAmount),
        annualRate: Number(agreement.loan.interestRate),
        tenureMonths: Number(agreement.loan.tenure),
        startDate: agreement.createdAt || new Date()
      });
      if (repaymentPlan.length) {
        await loanAgreementsCollection.updateOne(
          { _id: new ObjectId(agreementId) },
          { $set: { repaymentPlan } }
        );
      }
    }
    const paymentIdNumber = Number(paymentId);
    if (!Number.isFinite(paymentIdNumber)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid payment ID'
      });
    }
    const index = repaymentPlan.findIndex((item) => Number(item.id) === paymentIdNumber);

    if (index === -1) {
      return res.status(404).json({
        success: false,
        message: 'Payment not found'
      });
    }

    const url = `${req.protocol}://${req.get('host')}/uploads/agreements/${agreementId}/receipts/${req.file.filename}`;

    repaymentPlan[index] = {
      ...repaymentPlan[index],
      receiptUrl: url,
      receiptName: req.file.originalname
    };

    await loanAgreementsCollection.updateOne(
      { _id: new ObjectId(agreementId) },
      { $set: { repaymentPlan } }
    );

    res.status(201).json({
      success: true,
      data: {
        url,
        name: req.file.originalname
      }
    });
  } catch (error) {
    console.error('Error uploading receipt:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while uploading receipt'
    });
  }
});

// Reject repayment plan item
app.post('/api/loan-agreements/:agreementId/payments/:paymentId/reject', async (req, res) => {
  try {
    const { agreementId, paymentId } = req.params;

    if (!ObjectId.isValid(agreementId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid agreement ID'
      });
    }

    if (!paymentId || typeof paymentId !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Invalid payment ID'
      });
    }

    const agreement = await loanAgreementsCollection.findOne({
      _id: new ObjectId(agreementId)
    });

    if (!agreement) {
      return res.status(404).json({
        success: false,
        message: 'Agreement not found'
      });
    }

    let repaymentPlan = Array.isArray(agreement.repaymentPlan) ? agreement.repaymentPlan : [];
    if (!repaymentPlan.length && agreement.loan) {
      repaymentPlan = buildRepaymentPlan({
        principal: Number(agreement.loan.acceptedAmount),
        annualRate: Number(agreement.loan.interestRate),
        tenureMonths: Number(agreement.loan.tenure),
        startDate: agreement.createdAt || new Date()
      });
      if (repaymentPlan.length) {
        await loanAgreementsCollection.updateOne(
          { _id: new ObjectId(agreementId) },
          { $set: { repaymentPlan } }
        );
      }
    }

    const paymentIdNumber = Number(paymentId);
    if (!Number.isFinite(paymentIdNumber)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid payment ID'
      });
    }

    const index = repaymentPlan.findIndex((item) => Number(item.id) === paymentIdNumber);
    if (index === -1) {
      return res.status(404).json({
        success: false,
        message: 'Payment not found'
      });
    }

    repaymentPlan[index] = {
      ...repaymentPlan[index],
      status: 'rejected',
      rejectedAt: new Date().toISOString()
    };

    await loanAgreementsCollection.updateOne(
      { _id: new ObjectId(agreementId) },
      { $set: { repaymentPlan } }
    );

    res.status(200).json({
      success: true,
      data: { repaymentPlan }
    });
  } catch (error) {
    console.error('Error rejecting payment:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while rejecting payment'
    });
  }
});

// Get documents for a loan agreement
app.get('/api/loan-agreements/:agreementId/documents', async (req, res) => {
  try {
    const { agreementId } = req.params;

    if (!ObjectId.isValid(agreementId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid agreement ID'
      });
    }

    const agreement = await loanAgreementsCollection.findOne({
      _id: new ObjectId(agreementId)
    });

    if (!agreement) {
      return res.status(404).json({
        success: false,
        message: 'Agreement not found'
      });
    }

    const documents = Array.isArray(agreement.documents)
      ? agreement.documents.map((doc) => ({
          ...doc,
          deleteRequests: doc.deleteRequests || { borrower: false, lender: false }
        }))
      : [];

    res.status(200).json({
      success: true,
      data: documents
    });
  } catch (error) {
    console.error('Error fetching agreement documents:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching agreement documents'
    });
  }
});

// Upload document for a loan agreement
app.post('/api/loan-agreements/:agreementId/documents', agreementDocsUpload.single('file'), async (req, res) => {
  try {
    const { agreementId } = req.params;
    const { uploadedBy } = req.body;

    if (!ObjectId.isValid(agreementId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid agreement ID'
      });
    }

    const agreement = await loanAgreementsCollection.findOne({
      _id: new ObjectId(agreementId)
    });

    if (!agreement) {
      return res.status(404).json({
        success: false,
        message: 'Agreement not found'
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'File is required'
      });
    }

    const url = `${req.protocol}://${req.get('host')}/uploads/agreements/${agreementId}/documents/${req.file.filename}`;
    const entry = {
      name: req.file.originalname,
      url,
      type: req.file.mimetype,
      uploadedBy: uploadedBy === 'borrower' || uploadedBy === 'lender'
        ? uploadedBy
        : 'borrower',
      deleteRequests: { borrower: false, lender: false },
      createdAt: new Date()
    };

    await loanAgreementsCollection.updateOne(
      { _id: new ObjectId(agreementId) },
      { $push: { documents: entry } }
    );

    res.status(201).json({
      success: true,
      data: entry
    });
  } catch (error) {
    console.error('Error uploading agreement document:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while uploading agreement document'
    });
  }
});

// Request delete for a document (mutual confirmation)
app.post('/api/loan-agreements/:agreementId/documents/:documentId/delete-request', async (req, res) => {
  try {
    const { agreementId, documentId } = req.params;

    if (!ObjectId.isValid(agreementId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid agreement ID'
      });
    }

    const agreement = await loanAgreementsCollection.findOne({
      _id: new ObjectId(agreementId)
    });

    if (!agreement) {
      return res.status(404).json({
        success: false,
        message: 'Agreement not found'
      });
    }

    const documents = Array.isArray(agreement.documents) ? agreement.documents : [];
    const docIndex = documents.findIndex((doc) => String(doc._id || doc.id) === String(documentId));

    if (docIndex === -1) {
      return res.status(404).json({
        success: false,
        message: 'Document not found'
      });
    }

    const doc = documents[docIndex];
    const deleteRequests = {
      borrower: doc.deleteRequests && typeof doc.deleteRequests.borrower === 'boolean' ? doc.deleteRequests.borrower : false,
      lender: doc.deleteRequests && typeof doc.deleteRequests.lender === 'boolean' ? doc.deleteRequests.lender : false
    };

    const deleteAs = req.body && req.body.role === 'lender' ? 'lender' : 'borrower';
    deleteRequests[deleteAs] = true;

    if (deleteRequests.borrower && deleteRequests.lender) {
      const docUrl = doc.url || '';
      const relative = docUrl.includes('/uploads/')
        ? docUrl.substring(docUrl.indexOf('/uploads/') + '/uploads/'.length)
        : '';
      if (relative) {
        const filePath = path.join(__dirname, 'uploads', relative);
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      }
      documents.splice(docIndex, 1);
    } else {
      documents[docIndex] = {
        ...doc,
        deleteRequests
      };
    }

    await loanAgreementsCollection.updateOne(
      { _id: new ObjectId(agreementId) },
      { $set: { documents } }
    );

    const normalizedDocs = documents.map((d) => ({
      ...d,
      deleteRequests: d.deleteRequests || { borrower: false, lender: false }
    }));

    res.status(200).json({
      success: true,
      data: { documents: normalizedDocs }
    });
  } catch (error) {
    console.error('Error requesting document delete:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while requesting delete'
    });
  }
});

// Request delete for an agreement (mutual confirmation)
app.post('/api/loan-agreements/:agreementId/delete-request', async (req, res) => {
  try {
    const { agreementId } = req.params;

    if (!ObjectId.isValid(agreementId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid agreement ID'
      });
    }

    const agreement = await loanAgreementsCollection.findOne({
      _id: new ObjectId(agreementId)
    });

    if (!agreement) {
      return res.status(404).json({
        success: false,
        message: 'Agreement not found'
      });
    }

    const deleteRequests = {
      borrower: agreement.deleteRequests && typeof agreement.deleteRequests.borrower === 'boolean'
        ? agreement.deleteRequests.borrower
        : false,
      lender: agreement.deleteRequests && typeof agreement.deleteRequests.lender === 'boolean'
        ? agreement.deleteRequests.lender
        : false
    };

    const deleteAs = req.body && req.body.role === 'lender' ? 'lender' : 'borrower';
    deleteRequests[deleteAs] = true;

    let status = agreement.status || 'active';
    if (deleteRequests.borrower && deleteRequests.lender) {
      status = 'deleted';
    }

    await loanAgreementsCollection.updateOne(
      { _id: new ObjectId(agreementId) },
      { $set: { deleteRequests, status } }
    );

    res.status(200).json({
      success: true,
      data: { status: deleteRequests.borrower && deleteRequests.lender ? 'deleted' : 'pending' }
    });
  } catch (error) {
    console.error('Error requesting agreement delete:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while requesting delete'
    });
  }
});

// Upload attachment for loan agreement chat
app.post('/api/loan-agreements/:agreementId/attachments', agreementUpload.single('file'), async (req, res) => {
  try {
    const { agreementId } = req.params;

    if (!ObjectId.isValid(agreementId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid agreement ID'
      });
    }

    const agreement = await loanAgreementsCollection.findOne({
      _id: new ObjectId(agreementId)
    });

    if (!agreement) {
      return res.status(404).json({
        success: false,
        message: 'Agreement not found'
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'File is required'
      });
    }

    const publicUrl = `${req.protocol}://${req.get('host')}/uploads/agreements/${agreementId}/${req.file.filename}`;

    res.status(201).json({
      success: true,
      data: {
        url: publicUrl,
        name: req.file.originalname,
        type: req.file.mimetype
      }
    });
  } catch (error) {
    console.error('Error uploading agreement attachment:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while uploading attachment'
    });
  }
});

// Create offer for a loan request
app.post('/api/loan-requests/:id/offers', async (req, res) => {
  try {
    const { id } = req.params;
    const { lenderName, lenderEmail, amount, interestRate, tenureMonths, message, status } = req.body;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid loan request ID'
      });
    }

    const loanRequest = await loanRequestsCollection.findOne({
      _id: new ObjectId(id)
    });

    if (!loanRequest) {
      return res.status(404).json({
        success: false,
        message: 'Loan request not found'
      });
    }

    if (!lenderName || !lenderEmail || amount === undefined || interestRate === undefined || tenureMonths === undefined) {
      return res.status(400).json({
        success: false,
        message: 'Lender Name, Lender Email, Amount, Interest Rate, and Tenure Months are required'
      });
    }

    if (isNaN(amount) || Number(amount) <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Amount must be a positive number'
      });
    }

    if (isNaN(interestRate) || Number(interestRate) < 0) {
      return res.status(400).json({
        success: false,
        message: 'Interest Rate must be a non-negative number'
      });
    }

    if (isNaN(tenureMonths) || Number(tenureMonths) <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Tenure Months must be a positive number'
      });
    }

    const validStatuses = ['pending', 'accepted', 'rejected'];
    const normalizedStatus = status ? String(status).toLowerCase() : 'pending';
    if (!validStatuses.includes(normalizedStatus)) {
      return res.status(400).json({
        success: false,
        message: 'Status must be one of: pending, accepted, rejected'
      });
    }

    const createdOffer = {
      loanRequestId: new ObjectId(id),
      lenderName,
      lenderEmail,
      amount: Number(amount),
      interestRate: Number(interestRate),
      tenureMonths: Number(tenureMonths),
      message: message || '',
      status: normalizedStatus,
      createdAt: new Date()
    };

    const result = await offersCollection.insertOne(createdOffer);

    res.status(201).json({
      success: true,
      data: { ...createdOffer, _id: result.insertedId }
    });
  } catch (error) {
    console.error('Error creating offer:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while creating offer'
    });
  }
});

// Get all offers for a loan request
app.get('/api/loan-requests/:id/offers', async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid loan request ID'
      });
    }

    const loanRequest = await loanRequestsCollection.findOne({
      _id: new ObjectId(id)
    });

    if (!loanRequest) {
      return res.status(404).json({
        success: false,
        message: 'Loan request not found'
      });
    }

    const offers = await offersCollection
      .find({ loanRequestId: new ObjectId(id) })
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({
      success: true,
      data: offers
    });
  } catch (error) {
    console.error('Error fetching offers:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching offers'
    });
  }
});

// Delete offer for a loan request
app.delete('/api/loan-requests/:id/offers/:offerId', async (req, res) => {
  try {
    const { id, offerId } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid loan request ID'
      });
    }

    if (!ObjectId.isValid(offerId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid offer ID'
      });
    }

    const loanRequest = await loanRequestsCollection.findOne({
      _id: new ObjectId(id)
    });

    if (!loanRequest) {
      return res.status(404).json({
        success: false,
        message: 'Loan request not found'
      });
    }

    const offer = await offersCollection.findOne({
      _id: new ObjectId(offerId),
      loanRequestId: new ObjectId(id)
    });

    if (!offer) {
      return res.status(404).json({
        success: false,
        message: 'Offer not found'
      });
    }

    await offersCollection.deleteOne({ _id: new ObjectId(offerId) });

    res.status(200).json({
      success: true,
      message: 'Offer deleted'
    });
  } catch (error) {
    console.error('Error deleting offer:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while deleting offer'
    });
  }
});

// Create campaign endpoint
app.post('/api/campaigns', async (req, res) => {
  try {
    const { 
      campaignTitle,
      category,
      targetAmount,
      campaignDuration,
      location,
      shortDescription,
      campaignStory,
      campaignImages,
      campaignImage,
      urgencyLevel,
      campaignTags,
      creatorEmail
    } = req.body;

    // Validate required fields
    if (!campaignTitle || !category || !targetAmount || !campaignDuration || !location || !shortDescription || !campaignStory || !urgencyLevel) {
      return res.status(400).json({ 
        success: false, 
        message: 'Campaign Title, Category, Target Amount, Campaign Duration, Location, Short Description, Campaign Story, and Urgency Level are required' 
      });
    }

    // Validate target amount is a number
    if (isNaN(targetAmount) || targetAmount <= 0) {
      return res.status(400).json({ 
        success: false, 
        message: 'Target Amount must be a positive number' 
      });
    }

    // Validate urgency level
    const validUrgencyLevels = ['low', 'medium', 'high', 'critical'];
    if (!validUrgencyLevels.includes(urgencyLevel.toLowerCase())) {
      return res.status(400).json({ 
        success: false, 
        message: 'Urgency Level must be one of: low, medium, high, critical' 
      });
    }

    // Normalize images (optional)
    let normalizedImages = [];
    if (Array.isArray(campaignImages)) {
      normalizedImages = campaignImages.filter(Boolean);
    } else if (typeof campaignImages === 'string' && campaignImages.trim()) {
      normalizedImages = [campaignImages.trim()];
    }
    if (typeof campaignImage === 'string' && campaignImage.trim()) {
      normalizedImages.push(campaignImage.trim());
    }

    // Create new campaign
    const newCampaign = {
      campaignTitle,
      category,
      targetAmount: parseFloat(targetAmount),
      campaignDuration,
      location,
      shortDescription,
      campaignStory,
      campaignImages: normalizedImages,
      urgencyLevel: urgencyLevel.toLowerCase(),
      campaignTags: campaignTags || [],
      creatorEmail: creatorEmail || '',
      raisedAmount: 0,
      donorsCount: 0,
      status: 'active',
      createdAt: new Date()
    };

    const result = await campaignsCollection.insertOne(newCampaign);

    res.status(201).json({
      success: true,
      message: 'Campaign created successfully',
      campaignId: result.insertedId
    });

  } catch (error) {
    console.error('Campaign creation error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error while creating campaign' 
    });
  }
});

// Get all campaigns endpoint
app.get('/api/campaigns', async (req, res) => {
  try {
    const { category, urgencyLevel, status, creatorEmail } = req.query;
    
    // Build query filter
    let query = {};
    if (category) {
      query.category = category;
    }
    if (urgencyLevel) {
      query.urgencyLevel = urgencyLevel.toLowerCase();
    }
    if (status) {
      query.status = status;
    }
    if (creatorEmail) {
      query.creatorEmail = creatorEmail;
    }

    const campaigns = await campaignsCollection
      .find(query)
      .sort({ createdAt: -1 })
      .toArray();

    const campaignsWithImage = campaigns.map((campaign) => {
      const images = Array.isArray(campaign.campaignImages) ? campaign.campaignImages : [];
      return {
        ...campaign,
        campaignImage: images[0] || ''
      };
    });

    res.status(200).json(campaignsWithImage);

  } catch (error) {
    console.error('Error fetching campaigns:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error while fetching campaigns' 
    });
  }
});

// Get single campaign by ID
app.get('/api/campaigns/:id', async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ 
        success: false, 
        message: 'Invalid campaign ID' 
      });
    }

    const campaign = await campaignsCollection.findOne({ 
      _id: new ObjectId(id) 
    });

    if (!campaign) {
      return res.status(404).json({ 
        success: false, 
        message: 'Campaign not found' 
      });
    }

    const images = Array.isArray(campaign.campaignImages) ? campaign.campaignImages : [];

    res.status(200).json({
      success: true,
      data: {
        ...campaign,
        campaignImage: images[0] || ''
      }
    });

  } catch (error) {
    console.error('Error fetching campaign:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error while fetching campaign' 
    });
  }
});

// List all donations across campaigns (admin)
app.get('/api/donations', async (req, res) => {
  try {
    const donations = await donationsCollection
      .find({})
      .sort({ createdAt: -1 })
      .toArray();
    res.status(200).json({ success: true, data: donations });
  } catch (error) {
    console.error('Error fetching donations:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching donations'
    });
  }
});

// Get all donations for a campaign
app.get('/api/campaigns/:id/donations', async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid campaign ID'
      });
    }

    const campaign = await campaignsCollection.findOne({ _id: new ObjectId(id) });
    if (!campaign) {
      return res.status(404).json({
        success: false,
        message: 'Campaign not found'
      });
    }

    const donations = await donationsCollection
      .find({ campaignId: new ObjectId(id) })
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({
      success: true,
      data: donations
    });
  } catch (error) {
    console.error('Error fetching donations:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching donations'
    });
  }
});

// Create a donation for a campaign
app.post('/api/campaigns/:id/donations', async (req, res) => {
  try {
    const { id } = req.params;
    const { donorName, donorEmail, amount, message } = req.body;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid campaign ID'
      });
    }

    if (!donorName || !donorEmail || amount === undefined) {
      return res.status(400).json({
        success: false,
        message: 'Donor Name, Donor Email, and Amount are required'
      });
    }

    if (isNaN(amount) || Number(amount) <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Amount must be a positive number'
      });
    }

    const campaign = await campaignsCollection.findOne({ _id: new ObjectId(id) });
    if (!campaign) {
      return res.status(404).json({
        success: false,
        message: 'Campaign not found'
      });
    }

    const donation = {
      campaignId: new ObjectId(id),
      donorName,
      donorEmail,
      amount: Number(amount),
      message: message || '',
      createdAt: new Date()
    };

    const result = await donationsCollection.insertOne(donation);

    await campaignsCollection.updateOne(
      { _id: new ObjectId(id) },
      { $inc: { raisedAmount: Number(amount) } }
    );

    res.status(201).json({
      success: true,
      data: { ...donation, _id: result.insertedId }
    });
  } catch (error) {
    console.error('Error creating donation:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while creating donation'
    });
  }
});

// Delete a donation
app.delete('/api/campaigns/:id/donations/:donationId', async (req, res) => {
  try {
    const { id, donationId } = req.params;
    const { userEmail } = req.body;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid campaign ID'
      });
    }

    if (!ObjectId.isValid(donationId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid donation ID'
      });
    }

    const campaign = await campaignsCollection.findOne({ _id: new ObjectId(id) });
    if (!campaign) {
      return res.status(404).json({
        success: false,
        message: 'Campaign not found'
      });
    }

    const donation = await donationsCollection.findOne({
      _id: new ObjectId(donationId),
      campaignId: new ObjectId(id)
    });

    if (!donation) {
      return res.status(404).json({
        success: false,
        message: 'Donation not found'
      });
    }

    if (!userEmail || (donation.donorEmail !== userEmail && campaign.creatorEmail !== userEmail)) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden'
      });
    }

    await donationsCollection.deleteOne({ _id: new ObjectId(donationId) });

    await campaignsCollection.updateOne(
      { _id: new ObjectId(id) },
      { $inc: { raisedAmount: -Number(donation.amount || 0) } }
    );

    res.status(200).json({
      success: true,
      message: 'Donation deleted'
    });
  } catch (error) {
    console.error('Error deleting donation:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while deleting donation'
    });
  }
});

// Multer errors (file size/type)
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({
      success: false,
      message: err.message
    });
  }
  if (err && err.message && err.message.includes('Only PDF')) {
    return res.status(400).json({
      success: false,
      message: err.message
    });
  }
  next(err);
});

// Serve frontend (Vite build) with SPA fallback
app.use(express.static(path.join(__dirname, '..', 'fundmate-client', 'dist')));
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'fundmate-client', 'dist', 'index.html'));
});

server.listen(port, () => {
  console.log(`FundMate server is running on port: ${port}`);
});
