import crypto from 'crypto';
import db from '../config/database.js';

const TOKEN_EXPIRY_HOURS = 24;

export const generateScheduleToken = async (leadData) => {
  const token = crypto.randomBytes(24).toString('hex');
  const expiresAt = new Date(Date.now() + TOKEN_EXPIRY_HOURS * 60 * 60 * 1000);

  await db.query(`
    INSERT INTO schedule_tokens (token, lead_data, expires_at)
    VALUES (?, ?, ?)
  `, [token, JSON.stringify(leadData), expiresAt]);

  return token;
};

export const validateScheduleToken = async (token) => {
  const [rows] = await db.query(`
    SELECT * FROM schedule_tokens WHERE token = ?
  `, [token]);

  if (rows.length === 0) {
    return { valid: false, error: 'Invalid token' };
  }

  const record = rows[0];
  // Handle both pre-parsed JSON objects and JSON strings
  record.leadData = typeof record.lead_data === 'string' ? JSON.parse(record.lead_data) : record.lead_data;

  if (record.used) {
    return { valid: false, error: 'This link has already been used' };
  }

  if (new Date() > new Date(record.expires_at)) {
    return { valid: false, error: 'This link has expired' };
  }

  return { valid: true, data: record };
};

export const markTokenUsed = async (token) => {
  await db.query(`
    UPDATE schedule_tokens
    SET used = TRUE, used_at = NOW()
    WHERE token = ?
  `, [token]);
};

export const isSlotAvailable = async (date, time) => {
  const [rows] = await db.query(`
    SELECT id FROM booked_slots
    WHERE date = ? AND time = ?
    LIMIT 1
  `, [date, time]);

  return rows.length === 0;
};

export const bookTimeSlot = async (date, time, bookingData) => {
  try {
    await db.query(`
      INSERT INTO booked_slots (date, time, name, email, lead_id)
      VALUES (?, ?, ?, ?, ?)
    `, [
      date,
      time,
      bookingData.name,
      bookingData.email,
      bookingData.leadId || null
    ]);
    return true;
  } catch (err) {
    // Unique key constraint violation means slot already booked
    if (err.code === 'ER_DUP_ENTRY') {
      return false;
    }
    throw err;
  }
};

export const getAvailableSlotsForDate = async (date) => {
  const allSlots = [
    '09:00 AM', '10:00 AM', '11:00 AM', '12:00 PM',
    '02:00 PM', '03:00 PM', '04:00 PM', '05:00 PM'
  ];

  const [booked] = await db.query(`
    SELECT time FROM booked_slots WHERE date = ?
  `, [date]);

  const bookedTimes = new Set(booked.map(row => row.time));

  return allSlots.map(time => ({ time, booked: bookedTimes.has(time) }));
};

// Cleanup expired tokens daily
setInterval(async () => {
  await db.query(`
    DELETE FROM schedule_tokens
    WHERE expires_at < NOW()
  `);
}, 86400000);
