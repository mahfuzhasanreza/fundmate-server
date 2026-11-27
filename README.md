# FundMate Server

REST + WebSocket API for **FundMate**, a peer-to-peer lending and crowdfunding platform. It stores users, loan requests, lender offers, loan agreements, campaigns and donations in MongoDB, generates amortised repayment schedules, handles file uploads, and powers real-time borrower–lender chat over Socket.IO.

![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/Express-4.x-000000?logo=express&logoColor=white)
![MongoDB](https://img.shields.io/badge/MongoDB-Atlas-47A248?logo=mongodb&logoColor=white)
![Socket.IO](https://img.shields.io/badge/Socket.IO-4.x-010101?logo=socket.io&logoColor=white)
![Vercel](https://img.shields.io/badge/Deployed%20on-Vercel-000000?logo=vercel&logoColor=white)

**Live API:** https://fundmate-server-six.vercel.app &nbsp;·&nbsp; **Client:** https://yourfundmate.vercel.app &nbsp;·&nbsp; **Admin:** https://fundmate-console.vercel.app

---

## Table of Contents

- [Part of the FundMate Platform](#part-of-the-fundmate-platform)
- [Features](#features)
- [Tech Stack](#tech-stack)
- [Architecture](#architecture)
- [Data Model](#data-model)
- [Loan Lifecycle](#loan-lifecycle)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [API Reference](#api-reference)
- [Real-time Events](#real-time-events)
- [File Uploads](#file-uploads)
- [Deployment](#deployment)
- [Known Limitations](#known-limitations)
- [Author](#author)

---

## Part of the FundMate Platform

| Repository | Description |
| --- | --- |
| [fundmate-client](https://github.com/mahfuzhasanreza/fundmate-client) | Public web app for borrowers, lenders, campaign creators and donors |
| [fundmate-admin](https://github.com/mahfuzhasanreza/fundmate-admin) | Admin dashboard for monitoring and moderating platform activity |
| **fundmate-server** (this repo) | REST + Socket.IO backend shared by both front ends |

---

## Features

- **User accounts** – registration and login with `bcrypt`-hashed passwords.
- **Admin login** – credentials read from environment variables and compared in constant time (`crypto.timingSafeEqual`).
- **Loan requests** – borrowers post requests (amount, purpose, tenure, rate, schedule) with up to 5 PDF/JPG/PNG attachments.
- **Lender offers** – lenders submit counter-offers; borrowers accept one, and the rest are rejected automatically.
- **Loan agreements** – accepting an offer creates an agreement with a generated **amortised monthly repayment plan**.
- **Repayment tracking** – upload a receipt per instalment, mark it paid, or reject it.
- **Shared documents** – both parties can upload agreement documents; deletion requires **mutual consent** from borrower and lender.
- **Real-time chat** – Socket.IO rooms per agreement, with messages persisted to MongoDB.
- **Crowdfunding** – create campaigns, accept donations, and keep `raisedAmount` in sync.
- **Payment gateway** – SSLCommerz (sandbox) integration for campaign donations.

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| Runtime | Node.js |
| Web framework | Express 4 |
| Database | MongoDB Atlas (official `mongodb` driver v5) |
| Real-time | Socket.IO 4 |
| File uploads | Multer (disk storage) |
| Security | bcrypt, Node `crypto` |
| Payments | `sslcommerz-lts` |
| Config | dotenv |
| Dev tooling | nodemon |

---

## Architecture

```mermaid
flowchart LR
    subgraph Clients
        C["fundmate-client<br/>(React + Vite)"]
        A["fundmate-admin<br/>(React + Vite)"]
    end

    subgraph Server["fundmate-server (Express)"]
        R["REST API<br/>/api/*"]
        WS["Socket.IO<br/>agreement rooms"]
        U["Multer<br/>/uploads"]
        P["SSLCommerz<br/>/init"]
    end

    DB[("MongoDB Atlas<br/>fundMateDB")]
    FS[("Local disk<br/>uploads/")]
    SSL["SSLCommerz<br/>Gateway"]

    C -- HTTP/JSON --> R
    A -- HTTP/JSON --> R
    C <-- WebSocket --> WS
    C -- multipart --> U
    C -- redirect --> P
    R --> DB
    WS --> DB
    U --> FS
    P --> SSL
```

---

## Data Model

All collections live in the `fundMateDB` database.

```mermaid
erDiagram
    USERS {
        ObjectId _id
        string fullName
        string Email
        string Phone
        string Password "bcrypt hash"
        date createdAt
    }
    LOAN_REQUESTS {
        ObjectId _id
        string loanTitle
        number loanAmount
        string purpose
        string preferredTenure
        number interestRate
        string repaymentSchedule
        string userEmail
        string status "pending / accepted"
        ObjectId acceptedOfferId
        ObjectId agreementId
        array attachments
    }
    OFFERS {
        ObjectId _id
        ObjectId loanRequestId
        string lenderName
        string lenderEmail
        number amount
        number interestRate
        number tenureMonths
        string status "pending / accepted / rejected"
    }
    LOAN_AGREEMENTS {
        ObjectId _id
        ObjectId loanRequestId
        ObjectId offerId
        string status "active"
        object loan
        object borrower
        object lender
        array repaymentPlan
        array messages
        array documents
    }
    CAMPAIGNS {
        ObjectId _id
        string campaignTitle
        string category
        number targetAmount
        number raisedAmount
        string urgencyLevel
        string creatorEmail
        string status "active"
    }
    DONATIONS {
        ObjectId _id
        ObjectId campaignId
        string donorName
        string donorEmail
        number amount
    }

    LOAN_REQUESTS ||--o{ OFFERS : "receives"
    LOAN_REQUESTS ||--o| LOAN_AGREEMENTS : "becomes"
    OFFERS ||--o| LOAN_AGREEMENTS : "accepted as"
    CAMPAIGNS ||--o{ DONATIONS : "receives"
```

---

## Loan Lifecycle

```mermaid
sequenceDiagram
    autonumber
    actor B as Borrower
    actor L as Lender
    participant API as FundMate API
    participant DB as MongoDB

    B->>API: POST /api/loan-requests
    API->>DB: insert loanRequest (status: pending)
    L->>API: POST /api/loan-requests/:id/offers
    API->>DB: insert offer (status: pending)
    B->>API: POST /api/loan-requests/:loanId/offers/:offerId/accept
    API->>API: build amortised repayment plan
    API->>DB: insert loanAgreement (status: active)
    API->>DB: offer → accepted, other offers → rejected
    API->>DB: loanRequest → accepted
    API-->>B: { agreementId }

    loop Each monthly instalment
        B->>API: POST .../payments/:paymentId/receipt
        L->>API: POST .../payments/:paymentId/mark-paid (or /reject)
        API->>DB: update repaymentPlan[i]
    end
```

The monthly instalment uses the standard amortisation formula:

```
payment = P · r · (1 + r)^n / ((1 + r)^n − 1)     where r = annualRate / 12 / 100
```

If the rate is 0, the payment is simply `P / n`.

---

## Getting Started

### Prerequisites

- Node.js 18 or later
- A MongoDB Atlas cluster (or update the connection string in `index.js`)
- An SSLCommerz sandbox store (optional, for donation payments)

### Installation

```bash
git clone https://github.com/mahfuzhasanreza/fundmate-server.git
cd fundmate-server
npm install
```

Create a `.env` file in the project root (see [Environment Variables](#environment-variables)), then start the server:

```bash
npm run dev     # with auto-reload (nodemon)
npm start       # plain node
```

The API listens on `http://localhost:5000` by default.

### Scripts

| Script | Description |
| --- | --- |
| `npm start` | Start the server with Node |
| `npm run dev` | Start the server with nodemon (auto-restart on changes) |
| `npm run start:legacy` | Start with `--tls-min-v1.0` for older TLS environments |

---

## Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `PORT` | No | HTTP port (default `5000`) |
| `DB_USER` | Yes | MongoDB Atlas username |
| `DB_PASS` | Yes | MongoDB Atlas password |
| `ADMIN_EMAIL` | For admin panel | Email accepted by `POST /api/admin/login` |
| `ADMIN_PASSWORD` | For admin panel | Password accepted by `POST /api/admin/login` |
| `ADMIN_NAME` | No | Display name returned to the admin panel (default `Admin`) |
| `STORE_ID` | For payments | SSLCommerz store ID |
| `STORE_PASS` | For payments | SSLCommerz store password |

```env
PORT=5000
DB_USER=your_mongodb_user
DB_PASS=your_mongodb_password
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=change-me
ADMIN_NAME=Admin
STORE_ID=your_sslcommerz_store_id
STORE_PASS=your_sslcommerz_store_password
```

> If `ADMIN_EMAIL` or `ADMIN_PASSWORD` is missing, `/api/admin/login` responds with `503` and the admin panel can only be used in guest mode.

---

## API Reference

Most endpoints return a JSON envelope:

```json
{ "success": true, "data": { } }
{ "success": false, "message": "Reason for the failure" }
```

### Authentication

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/api/register` | Register a user (`fullName`, `Email`, `Phone`, `Password`) |
| `POST` | `/api/login` | Log in with `Email` and `Password` |
| `POST` | `/api/admin/login` | Admin login with `email` and `password` |

### Loan Requests & Offers

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/api/loan-requests` | Create a loan request (`multipart/form-data`, field `attachments`, max 5 files) |
| `GET` | `/api/loan-requests` | List loan requests (filter with `status`, `userEmail`) |
| `GET` | `/api/loan-requests/:id` | Get one loan request |
| `POST` | `/api/loan-requests/:id/offers` | Submit an offer on a loan request |
| `GET` | `/api/loan-requests/:id/offers` | List offers for a loan request |
| `DELETE` | `/api/loan-requests/:id/offers/:offerId` | Withdraw an offer |
| `POST` | `/api/loan-requests/:loanId/offers/:offerId/accept` | Accept an offer and create an agreement |
| `GET` | `/api/offers` | List offers |

### Loan Agreements

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/loan-agreements` | List all agreements (admin) |
| `GET` | `/api/loan-agreements/:agreementId` | Get one agreement with its repayment plan, messages and documents |
| `POST` | `/api/loan-agreements/:agreementId/payments/:paymentId/receipt` | Upload a payment receipt (field `file`) |
| `POST` | `/api/loan-agreements/:agreementId/payments/:paymentId/mark-paid` | Mark an instalment as paid |
| `POST` | `/api/loan-agreements/:agreementId/payments/:paymentId/reject` | Reject an instalment payment |
| `GET` | `/api/loan-agreements/:agreementId/documents` | List shared documents |
| `POST` | `/api/loan-agreements/:agreementId/documents` | Upload a shared document (field `file`) |
| `POST` | `/api/loan-agreements/:agreementId/documents/:documentId/delete-request` | Request deletion of a document (`role`: `borrower` / `lender`) |
| `POST` | `/api/loan-agreements/:agreementId/delete-request` | Request deletion of the agreement (mutual confirmation) |
| `POST` | `/api/loan-agreements/:agreementId/attachments` | Upload an attachment to an agreement |

### Campaigns & Donations

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/api/campaigns` | Create a campaign |
| `GET` | `/api/campaigns` | List campaigns |
| `GET` | `/api/campaigns/:id` | Get one campaign |
| `GET` | `/api/campaigns/:id/donations` | List donations for a campaign |
| `POST` | `/api/campaigns/:id/donations` | Add a donation (updates `raisedAmount`) |
| `DELETE` | `/api/campaigns/:id/donations/:donationId` | Delete a donation (donor or campaign creator only) |
| `GET` | `/api/donations` | List all donations (admin) |

### Payments (SSLCommerz)

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/init?campaignId=...` | Start an SSLCommerz sandbox session and redirect to the gateway |

---

## Real-time Events

The Socket.IO server shares the HTTP server's port. Each agreement has its own room named `agreement:<agreementId>`.

```mermaid
sequenceDiagram
    participant B as Borrower (browser)
    participant S as Socket.IO server
    participant DB as MongoDB
    participant L as Lender (browser)

    B->>S: agreement:join { agreementId }
    L->>S: agreement:join { agreementId }
    B->>S: agreement:message { agreementId, message }
    S->>DB: $push into agreement.messages
    S-->>B: agreement:message { agreementId, message }
    S-->>L: agreement:message { agreementId, message }
    B->>S: agreement:leave { agreementId }
```

| Event | Direction | Payload |
| --- | --- | --- |
| `agreement:join` | client → server | `{ agreementId }` |
| `agreement:message` | client → server | `{ agreementId, message, senderEmail? }` |
| `agreement:message` | server → room | `{ agreementId, message: { id, sender, message, timestamp, attachments } }` |
| `agreement:leave` | client → server | `{ agreementId }` |

If the sender role is not supplied, the server works it out by matching `senderEmail` against the agreement's borrower and lender.

---

## File Uploads

Files are stored on local disk and served statically from `/uploads`.

| Upload | Location | Allowed types | Max size |
| --- | --- | --- | --- |
| Loan attachments | `uploads/loan-attachments/` | PDF, JPG, PNG | 5 MB, 5 files |
| Payment receipts | `uploads/agreements/<id>/receipts/` | PDF, JPG, PNG | 5 MB |
| Agreement documents | `uploads/agreements/<id>/documents/` | PDF, JPG, PNG, DOC, DOCX | 5 MB |
| Agreement attachments | `uploads/agreements/<id>/` | Any | — |

File names are sanitised and prefixed with a timestamp. Multer errors come back as `400` responses.

---

## Project Structure

```
fundmate-server/
├── index.js        # Express app, Socket.IO, routes and MongoDB setup
├── uploads/        # Uploaded files (git-ignored)
├── vercel.json     # Vercel deployment config
├── package.json
└── .env            # Local secrets (git-ignored)
```

---

## Deployment

The project includes a `vercel.json` that routes every request to `index.js` through `@vercel/node`.

```bash
npm i -g vercel
vercel --prod
```

Add all [environment variables](#environment-variables) in the Vercel project settings, and allow Vercel's IP range in MongoDB Atlas network access.

---

## Known Limitations

- **WebSockets on Vercel:** serverless functions do not keep Socket.IO connections open, so real-time chat needs a long-running host (Render, Railway, a VPS, or local `npm start`). Point the client's `VITE_SOCKET_URL` at that host.
- **Ephemeral uploads:** on serverless hosts the `uploads/` directory is not persistent. Use object storage (S3, Cloudinary, Firebase Storage) in production.
- **SSLCommerz is sandbox-only:** `/init` uses a fixed amount and `localhost` callback URLs, and `/validate` is still a stub.
- **No token-based auth:** protected actions are not yet guarded by JWT or session middleware.

---

## Author

**Mahfuz Hasan Reza** – [@mahfuzhasanreza](https://github.com/mahfuzhasanreza)
