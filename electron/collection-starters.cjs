/**
 * FRIDAY · ready-made collections
 *
 * What a useful set for a common purpose looks like: a name, what belongs in it, whether it stays on this PC, the words
 * its files are usually named with (only names are looked at, and only when the owner presses "Find my files"), and
 * questions to ask it. A starter adds no file by itself.
 */
"use strict";

const STARTERS = Object.freeze(
  [
    {
      id: "gst-business",
      name: "GST and business papers",
      about: "GST returns, invoices, tax letters and challans of the business.",
      private: true,
      belongs: ["GST returns and challans", "Sale and purchase invoices", "Notices and replies"],
      find: "gst gstr gstr1 gstr3b invoice bill challan return notice tax tds eway",
      questions: ["Which invoices are from last month?", "Notice ka jawab kab tak dena hai?"],
    },
    {
      id: "home-papers",
      name: "Home papers",
      about: "Electricity, water and gas bills, rent, property papers and house tax.",
      private: true,
      belongs: ["Bills", "Rent and property papers", "House tax receipts"],
      find: "electricity bijli water gas rent property registry house tax bill receipt agreement",
      questions: ["How much was the last electricity bill?", "Rent agreement kab khatam hoga?"],
    },
    {
      id: "warranties",
      name: "Warranties and manuals",
      about: "Bills, warranty cards and manuals of things in the house and the office.",
      private: false,
      belongs: ["Purchase bills", "Warranty cards", "User manuals"],
      find: "warranty guarantee manual guide invoice purchase bill amc service",
      questions: ["Is the washing machine still under warranty?", "How do I reset the router?"],
    },
    {
      id: "insurance",
      name: "Insurance",
      about: "Health, car, life and home policies, with claims and renewal dates.",
      private: true,
      belongs: ["Policies", "Premium receipts", "Claims"],
      find: "insurance policy premium claim health mediclaim lic motor renewal bima",
      questions: ["When does the car policy end?", "What does the health policy not cover?"],
    },
    {
      id: "health-records",
      name: "Health records",
      about: "Reports, prescriptions and discharge papers of the family.",
      private: true,
      belongs: ["Test reports", "Prescriptions", "Hospital papers"],
      find: "report prescription blood test lab scan xray mri discharge hospital doctor medical",
      questions: ["What was the sugar level in the last report?", "Kaun si dawai likhi thi?"],
    },
    {
      id: "study-notes",
      name: "Study notes",
      about: "Notes, books, past papers and the syllabus of what you are learning.",
      private: false,
      belongs: ["Notes and slides", "Books", "Past papers and syllabus"],
      find: "notes syllabus chapter lecture question paper exam book assignment study unit",
      questions: ["Explain chapter 3 in simple words.", "Is chapter ke important questions batao."],
    },
    {
      id: "contracts",
      name: "Contracts and agreements",
      about: "Agreements with clients, vendors, staff and landlords.",
      private: true,
      belongs: ["Signed agreements", "Work orders", "Terms and annexures"],
      find: "agreement contract mou nda work order terms annexure addendum lease",
      questions: ["What is the notice period?", "Payment kitne din me karna hai?"],
    },
    {
      id: "tenders",
      name: "Tenders",
      about: "Tender papers, corrigenda, drawings and what was sent.",
      private: false,
      belongs: ["Tender documents", "BOQ and drawings", "Corrigenda"],
      find: "tender nit boq corrigendum bid eoi rfp emd drawing specification",
      questions: ["What is the EMD and the last date?", "Eligibility me kya chahiye?"],
    },
    {
      id: "travel",
      name: "Travel",
      about: "Tickets, hotel bookings, plans and guides for a trip.",
      private: true,
      belongs: ["Tickets", "Hotel bookings", "Plans and guides"],
      find: "ticket boarding pass itinerary hotel booking flight train irctc visa trip travel",
      questions: ["What time is the return flight?", "Hotel ka address kya hai?"],
    },
    {
      id: "project-handbook",
      name: "Project handbook",
      about: "Plans, meeting notes, drawings and decisions of one project.",
      private: false,
      belongs: ["Plans", "Meeting notes", "Decisions and changes"],
      find: "plan scope minutes meeting mom requirement design decision schedule project",
      questions: ["What did we decide about the deadline?", "Meeting me kya tay hua tha?"],
    },
    {
      id: "recipes",
      name: "Recipes",
      about: "Recipes you saved as files or web pages.",
      private: false,
      belongs: ["Recipe files", "Recipe web pages"],
      find: "recipe cooking khana masala cake curry sabzi",
      questions: ["What can I make with paneer?", "Rajma kitni der pakana hai?"],
    },
    {
      id: "reading",
      name: "Reading and research",
      about: "Articles, papers and web pages on a subject you follow.",
      private: false,
      belongs: ["Papers", "Articles", "Web pages"],
      find: "paper article research study journal report whitepaper review",
      questions: ["What do these papers agree on?", "In articles ka nichod batao."],
    },
  ].map((starter) => Object.freeze(starter)),
);

const starterOf = (id) => STARTERS.find((row) => row.id === id) ?? null;

module.exports = { STARTERS, starterOf };
