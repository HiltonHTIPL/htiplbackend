import frappeCrmClient from "../utils/frappeCrmClient.js";
import logger from "../utils/logger.js";
import { isSlotAvailable, bookTimeSlot } from "../utils/scheduleTokenMysql.js";
import { createMeetLink } from "../utils/googleMeetClient.js";
import { getBookingConfirmationEmail } from "../utils/emailTemplates.js";
import { generateICalEvent } from "../utils/icalGenerator.js";
import emailService from "../utils/emailService.js";

// Stats object for dashboard
export const stats = {
  success: 0,
  failed: 0,
  recentActivity: [],
};

const DEFAULT_DURATION = 30;
const DEFAULT_TOPIC = "Discovery Call";

const pickDuration = (form) => {
  const d = parseInt(form.duration, 10);
  return Number.isFinite(d) && d > 0 ? d : DEFAULT_DURATION;
};
const pickTopic = (form) => (form.topic && String(form.topic).trim()) || DEFAULT_TOPIC;

const isCareerApplication = (form) =>
  form?.orgType === "Career Application" || form?.interest === "Career Opportunity";

export const createLead = async (req, res) => {
  try {
    const form = req.body;

    const firstName = form.firstName || form.firstname || form.fname || '';
    const lastName = form.lastName || form.lastname || form.lname || '';
    const fullName = `${firstName} ${lastName}`.trim() || "New Lead";

    const { preferredDate, preferredTime, preferredTimezone } = form;

    logger.info({ form }, "📩 Incoming Lead Submission");

    // ── Career applications go to ERPNext Career Inquiry, not CRM Lead ──
    if (isCareerApplication(form)) {
      const result = await frappeCrmClient.submitCareerInquiry(form);
      stats.success++;
      stats.recentActivity.unshift({
        time: new Date().toISOString(),
        status: "Success",
        detail: `Career Inquiry: ${fullName}`,
      });
      if (stats.recentActivity.length > 10) stats.recentActivity.pop();
      return res.json({
        success: true,
        message: "Career application received",
        data: result,
        booking: null,
      });
    }

    // ── If a slot was picked, reserve it BEFORE creating the lead ─────
    let slotBooked = false;
    if (preferredDate && preferredTime) {
      if (!(await isSlotAvailable(preferredDate, preferredTime))) {
        return res.status(409).json({
          success: false,
          message: "This time slot is no longer available. Please pick another time.",
        });
      }

      slotBooked = await bookTimeSlot(preferredDate, preferredTime, {
        name: fullName,
        email: form.email,
      });

      if (!slotBooked) {
        return res.status(409).json({
          success: false,
          message: "This time slot was just taken. Please pick another time.",
        });
      }
      logger.info({ preferredDate, preferredTime }, "✅ Slot reserved for lead");
    }

    // ── Create lead in Frappe CRM ─────────────────────────────────────
    const result = await frappeCrmClient.createLead(form);
    const leadName = result?.data?.name;

    // Save follow-up email as draft in Frappe CRM
    if (leadName) {
      try {
        await frappeCrmClient.createEmailDraft(leadName, form);
        logger.info({ leadName }, "✅ Email draft saved in Frappe CRM");
      } catch (draftErr) {
        logger.warn({ err: draftErr.message }, "⚠️ Failed to save email draft in Frappe CRM");
      }
    }

    // ── If slot was booked, generate Meet link, email, CRM note ───────
    let joinLink = null;
    if (slotBooked) {
      joinLink = process.env.MEETING_JOIN_LINK || "https://meet.google.com/lookup/hephzibah";
      try {
        const meetLink = await createMeetLink({
          date: preferredDate,
          time: preferredTime,
          duration: pickDuration(form),
          name: fullName,
          email: form.email,
          topic: pickTopic(form),
        });
        if (meetLink) {
          joinLink = meetLink;
          logger.info({ joinLink }, "✅ Google Meet link generated");
        }
      } catch (meetErr) {
        logger.warn({ err: meetErr.message }, "⚠️ Meet link generation failed, using fallback");
      }

      // Push meeting details to Frappe CRM as a note on the lead
      if (leadName) {
        try {
          await frappeCrmClient.createMeetingNote(leadName, {
            date: preferredDate,
            time: preferredTime,
            duration: pickDuration(form),
            topic: pickTopic(form),
            joinLink,
            timezone: preferredTimezone || "America/New_York",
            source: "Contact Form",
          });
        } catch (noteErr) {
          logger.warn({ err: noteErr.message }, "⚠️ Failed to push meeting note to Frappe CRM");
        }

        try {
          await frappeCrmClient.createEvent(leadName, {
            date: preferredDate,
            time: preferredTime,
            duration: pickDuration(form),
            topic: pickTopic(form),
            joinLink,
            timezone: preferredTimezone || "America/New_York",
            name: fullName,
            email: form.email,
          });
          logger.info({ leadName }, "✅ Event added to CRM Lead");
        } catch (eventErr) {
          logger.warn({ err: eventErr.message }, "⚠️ Failed to add Event to CRM Lead");
        }
      }

      // Send confirmation email with iCal attachment
      try {
        const icalContent = generateICalEvent(
          preferredDate, preferredTime, pickDuration(form), pickTopic(form), fullName, form.email, joinLink
        );
        const html = getBookingConfirmationEmail(
          fullName, preferredDate, preferredTime, pickDuration(form), pickTopic(form), joinLink
        );
        await emailService.sendEmail({
          to: form.email,
          subject: `✅ Meeting Confirmed: ${preferredDate} at ${preferredTime}`,
          html,
          attachments: [{
            filename: "meeting.ics",
            content: icalContent,
            contentType: "text/calendar",
          }],
        });

        if (process.env.NOTIFICATION_EMAIL) {
          await emailService.sendEmail({
            to: process.env.NOTIFICATION_EMAIL,
            subject: `New Meeting Scheduled: ${fullName}`,
            html: `<p>A new meeting has been scheduled via the contact form:</p>
              <ul>
                <li>Name: ${fullName}</li>
                <li>Email: ${form.email}</li>
                <li>Organization: ${form.organization || ""}</li>
                <li>Date: ${preferredDate}</li>
                <li>Time: ${preferredTime}</li>
                <li>Meet Link: <a href="${joinLink}">${joinLink}</a></li>
              </ul>`,
            attachments: [{
              filename: "meeting.ics",
              content: icalContent,
              contentType: "text/calendar",
            }],
          });
        }
      } catch (emailErr) {
        logger.warn({ err: emailErr.message }, "⚠️ Failed to send confirmation email");
      }
    }

    // Stats
    stats.success++;
    stats.recentActivity.unshift({
      time: new Date().toISOString(),
      status: "Success",
      detail: slotBooked ? `${fullName} (booked ${preferredDate} ${preferredTime})` : fullName,
    });
    if (stats.recentActivity.length > 10) stats.recentActivity.pop();

    res.json({
      success: true,
      message: slotBooked ? "Lead created and meeting scheduled" : "Lead created successfully",
      data: result,
      booking: slotBooked
        ? { date: preferredDate, time: preferredTime, joinLink, duration: pickDuration(form), topic: pickTopic(form) }
        : null,
    });
  } catch (error) {
    stats.failed++;
    stats.recentActivity.unshift({
      time: new Date().toISOString(),
      status: "Error",
      detail: "Internal Server Error",
    });
    if (stats.recentActivity.length > 10) stats.recentActivity.pop();

    logger.error(
      { err: error.message, cause: error.cause?.message, cause_code: error.cause?.code },
      "🔥 Server Error during Lead Creation"
    );
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
};
