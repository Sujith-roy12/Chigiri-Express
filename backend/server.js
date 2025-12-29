const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const { v4: uuidv4 } = require("uuid");
const QRCode = require('qrcode');

const User = require("./user");
const Ticket = require("./ticket");
const sendTicketEmail = require("./emailService");

const app = express();
app.use(cors());
app.use(express.json());

/* =========================
   DATABASE CONNECTION
========================= */
mongoose
  .connect("mongodb://127.0.0.1:27017/chigiri_booking_v2")
  .then(() => console.log("✅ MongoDB Connected"))
  .catch(err => console.error(err));

/* =========================
   PREDEFINED STOPS WITH GEOLOCATION
========================= */
const STOPS = {
  "Navanagar": { distance: 0, lat: 15.8497, lng: 74.4977 },
  "Keshwapur": { distance: 2, lat: 15.8575, lng: 74.5129 },
  "CBT": { distance: 4, lat: 15.8612, lng: 74.5083 },
  "Unkal": { distance: 6, lat: 15.8675, lng: 74.5189 },
  "Vidyanagar": { distance: 8, lat: 15.8731, lng: 74.5256 },
  "Gokul Road": { distance: 10, lat: 15.8814, lng: 74.5311 },
  "Airport Road": { distance: 12, lat: 15.8900, lng: 74.5400 }
};

/* =========================
   GET ALL STOPS (for frontend dropdown)
========================= */
app.get("/api/stops", (req, res) => {
  res.json(Object.keys(STOPS));
});

/* =========================
   DISTANCE & FARE
========================= */
function calculateDistance(from, to) {
  if (!STOPS[from] || !STOPS[to]) return null;
  return Math.abs(STOPS[to].distance - STOPS[from].distance);
}

function calculateFare(from, to) {
  const distance = calculateDistance(from, to);
  if (distance === null) return null;

  const ratePerKm = 5;
  const minimumFare = 10;
  const fare = Math.max(distance * ratePerKm, minimumFare);

  return { distance, fare };
}

/* =========================
   GEOLOCATION HELPER FUNCTIONS
========================= */
function calculateGeoDistance(lat1, lon1, lat2, lon2) {
  const R = 6371e3; // Earth's radius in meters
  const φ1 = lat1 * Math.PI / 180;
  const φ2 = lat2 * Math.PI / 180;
  const Δφ = (lat2 - lat1) * Math.PI / 180;
  const Δλ = (lon2 - lon1) * Math.PI / 180;

  const a = Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
            Math.cos(φ1) * Math.cos(φ2) *
            Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c; // Distance in meters
}

/* =========================
   AUTH ROUTES
========================= */
app.post("/api/register", async (req, res) => {
  try {
    const user = new User(req.body);
    await user.save();
    res.json({ message: "User registered successfully" });
  } catch {
    res.status(500).json({ message: "Registration failed" });
  }
});

app.post("/api/login", async (req, res) => {
  const user = await User.findOne(req.body);
  if (!user) return res.status(401).json({ message: "Invalid credentials" });
  res.json(user);
});

/* =========================
   CREATE TICKET + EMAIL WITH QR CODE
========================= */
app.post("/api/create-ticket", async (req, res) => {
  try {
    const { userId, from, to } = req.body;

    // VALIDATION: Check if from and to are the same
    if (from === to) {
      return res.status(400).json({ 
        message: "Source and destination cannot be the same. Please select different stops." 
      });
    }

    // VALIDATION: Check if stops are valid
    if (!STOPS.hasOwnProperty(from) || !STOPS.hasOwnProperty(to)) {
      return res.status(400).json({ 
        message: "Invalid stop selected. Please choose from the available stops." 
      });
    }

    const fareData = calculateFare(from, to);
    if (!fareData) {
      return res.status(400).json({ message: "Invalid stops selected" });
    }

    const user = await User.findById(userId).lean();
    
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    console.log("📋 User data for email:", {
      name: user.name,
      email: user.email
    });

    const ticketId = uuidv4();
    const validTill = new Date(Date.now() + 24 * 60 * 60 * 1000);

    // Create ticket with geolocation data
    const ticket = new Ticket({
      userId,
      from,
      to,
      distance: fareData.distance,
      amount: fareData.fare,
      ticketId,
      status: "active",
      validTill,
      scannedAtSource: false,
      scannedAtDestination: false,
      allowedSourceLocation: {
        lat: STOPS[from].lat,
        lng: STOPS[from].lng,
        radius: 200 // 200 meters radius
      },
      allowedDestinationLocation: {
        lat: STOPS[to].lat,
        lng: STOPS[to].lng,
        radius: 200 // 200 meters radius
      }
    });

    await ticket.save();

    // Generate QR code data
    const qrData = {
      ticketId: ticketId,
      from: from,
      to: to,
      validTill: validTill.toISOString(),
      type: "chigiri_express_ticket",
      version: "1.0"
    };

    // Generate QR code image as base64
    const qrCodeDataURL = await QRCode.toDataURL(JSON.stringify(qrData), {
  errorCorrectionLevel: 'M',   // reduced error correction → smaller size
  margin: 0,                   // no padding → smaller size
  width: 180,                  // reduced from 300 → 180
  color: {
    dark: '#000000',
    light: '#FFFFFF'
  }
});
app.get("/api/scan-ticket/:ticketId", async (req, res) => {
  try {
    const ticket = await Ticket.findOne({ ticketId: req.params.ticketId })
      .populate("userId", "name");

    if (!ticket) {
      return res.status(404).json({ message: "Ticket not found" });
    }

    res.json({
      ticketId: ticket.ticketId,
      userName: ticket.userId.name,
      from: ticket.from,
      to: ticket.to,
      distance: ticket.distance,
      amount: ticket.amount,
      createdAt: ticket.createdAt,
      validTill: ticket.validTill
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});



    // Send email with user name and QR code
    await sendTicketEmail(
      user.email,
      {
        from,
        to,
        distance: fareData.distance,
        amount: fareData.fare,
        ticketId: ticket.ticketId,
        validTill: ticket.validTill,
        createdAt: ticket.createdAt,
        qrCodeDataURL: qrCodeDataURL
      },
      user.name
    );

   res.json({
  message: "Ticket booked & email sent successfully",
  ticket: {
    ...ticket._doc,
    qrCodeDataURL: qrCodeDataURL
  }
});


  } catch (err) {
    console.error("Ticket booking error:", err);
    res.status(500).json({ message: "Ticket booking failed" });
  }
});

/* =========================
   VALIDATE TICKET WITH GEOLOCATION
========================= */
app.post("/api/validate-ticket", async (req, res) => {
  try {
    const { ticketId, currentLat, currentLng, scanType } = req.body;

    // Validate required fields
    if (!ticketId || !scanType) {
      return res.status(400).json({ 
        valid: false, 
        message: "Ticket ID and scan type are required" 
      });
    }

    const ticket = await Ticket.findOne({ ticketId });

    if (!ticket) {
      return res.json({ 
        valid: false, 
        message: "Invalid ticket" 
      });
    }

    if (ticket.status !== "active") {
      return res.json({ 
        valid: false, 
        message: "Ticket already used or expired" 
      });
    }

    if (new Date() > ticket.validTill) {
      ticket.status = "expired";
      await ticket.save();
      return res.json({ 
        valid: false, 
        message: "Ticket expired" 
      });
    }

    // Determine which location to check based on scan type
    let allowedLocation, locationName;
    if (scanType === "entry") {
      allowedLocation = ticket.allowedSourceLocation;
      locationName = ticket.from;
      
      // Check if already scanned at source
      if (ticket.scannedAtSource) {
        return res.json({ 
          valid: false, 
          message: "Ticket already scanned at source station" 
        });
      }
    } else if (scanType === "exit") {
      allowedLocation = ticket.allowedDestinationLocation;
      locationName = ticket.to;
      
      // Check if already scanned at destination
      if (ticket.scannedAtDestination) {
        return res.json({ 
          valid: false, 
          message: "Ticket already scanned at destination station" 
        });
      }
      
      // Check if ticket was scanned at source first
      if (!ticket.scannedAtSource) {
        return res.json({ 
          valid: false, 
          message: "Ticket must be scanned at source station first" 
        });
      }
    } else {
      return res.json({ 
        valid: false, 
        message: "Invalid scan type. Use 'entry' or 'exit'" 
      });
    }

    // Check geolocation if coordinates provided
    if (currentLat && currentLng) {
      const distance = calculateGeoDistance(
        currentLat, 
        currentLng,
        allowedLocation.lat,
        allowedLocation.lng
      );

      // Check if within allowed radius (200 meters)
      if (distance > allowedLocation.radius) {
        return res.json({ 
          valid: false, 
          message: `You must be at ${locationName} station to scan. Distance: ${Math.round(distance)}m` 
        });
      }
    }

    // Update ticket based on scan type
    if (scanType === "entry") {
      ticket.scannedAtSource = true;
      ticket.sourceScanTime = new Date();
    } else if (scanType === "exit") {
      ticket.scannedAtDestination = true;
      ticket.destinationScanTime = new Date();
      ticket.status = "used"; // Mark as used after destination scan
    }

    await ticket.save();

    return res.json({
      valid: true,
      message: `Ticket validated successfully at ${locationName}`,
      scanType,
      location: locationName,
      action: scanType === "entry" ? "Board the bus" : "Exit the bus",
      ticketStatus: ticket.status
    });

  } catch (err) {
    console.error("Validation error:", err);
    return res.status(500).json({ 
      valid: false, 
      message: "Server error during validation" 
    });
  }
});

/* =========================
   SIMPLE VALIDATE TICKET (Backward compatibility)
========================= */
app.get("/api/validate/:ticketId", async (req, res) => {
  try {
    const ticket = await Ticket.findOne({ ticketId: req.params.ticketId });

    if (!ticket)
      return res.json({ valid: false, message: "Invalid ticket" });

    if (ticket.status !== "active")
      return res.json({ valid: false, message: "Ticket already used or expired" });

    if (new Date() > ticket.validTill) {
      ticket.status = "expired";
      await ticket.save();
      return res.json({ valid: false, message: "Ticket expired" });
    }

    res.json({ valid: true, message: "Ticket valid" });
  } catch (err) {
    console.error("Validation error:", err);
    res.status(500).json({ valid: false, message: "Server error" });
  }
});

/* =========================
   GET USER TICKETS
========================= */
app.get("/api/user-tickets/:userId", async (req, res) => {
  try {
    const tickets = await Ticket.find({ userId: req.params.userId })
      .sort({ createdAt: -1 })
      .limit(10);
    res.json(tickets);
  } catch (err) {
    res.status(500).json({ message: "Error fetching tickets" });
  }
});

/* =========================
   GET TICKET DETAILS
========================= */
app.get("/api/ticket/:ticketId", async (req, res) => {
  try {
    const ticket = await Ticket.findOne({ ticketId: req.params.ticketId })
      .populate('userId', 'name email');
    
    if (!ticket) {
      return res.status(404).json({ message: "Ticket not found" });
    }

    res.json(ticket);
  } catch (err) {
    res.status(500).json({ message: "Error fetching ticket details" });
  }
});

/* =========================
   GENERATE QR CODE FOR EXISTING TICKET
========================= */
app.get("/api/ticket-qr/:ticketId", async (req, res) => {
  try {
    const ticket = await Ticket.findOne({ ticketId: req.params.ticketId });
    
    if (!ticket) {
      return res.status(404).json({ message: "Ticket not found" });
    }

    const qrData = {
      ticketId: ticket.ticketId,
      from: ticket.from,
      to: ticket.to,
      validTill: ticket.validTill.toISOString(),
      type: "chigiri_express_ticket",
      version: "1.0"
    };

    const qrCodeDataURL = await QRCode.toDataURL(JSON.stringify(qrData), {
      errorCorrectionLevel: 'H',
      margin: 1,
      width: 300
    });

    res.json({
      ticketId: ticket.ticketId,
      qrData: qrData,
      qrCodeDataURL: qrCodeDataURL
    });
  } catch (err) {
    console.error("QR generation error:", err);
    res.status(500).json({ message: "Error generating QR code" });
  }
});

/* =========================
   SERVER START
========================= */
app.listen(5000, () => {
  console.log("🚀 Server running on port 5000");
  console.log("📍 Available endpoints:");
  console.log("  POST   /api/create-ticket");
  console.log("  POST   /api/validate-ticket (with geolocation)");
  console.log("  GET    /api/validate/:ticketId (simple validation)");
  console.log("  GET    /api/ticket-qr/:ticketId");
  console.log("  GET    /api/user-tickets/:userId");
  console.log("  GET    /api/stops");
});