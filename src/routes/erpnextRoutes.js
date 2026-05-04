import express from "express";
import fetch from "node-fetch";
import FormData from "form-data";
import multer from "multer";
import logger from "../utils/logger.js";

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const FRAPPE_URL = () => process.env.FRAPPE_URL;
const authHeader = () => {
  const key = process.env.FRAPPE_API_KEY;
  const secret = process.env.FRAPPE_API_SECRET;
  return key && secret ? { Authorization: `token ${key}:${secret}` } : {};
};

// Proxy: file upload
router.post("/erpnext/upload-file", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: "No file provided" });

    const form = new FormData();
    form.append("file", req.file.buffer, { filename: req.file.originalname, contentType: req.file.mimetype });
    form.append("is_private", "0");

    const upstream = await fetch(`${FRAPPE_URL()}/api/method/upload_file`, {
      method: "POST",
      headers: { ...authHeader(), ...form.getHeaders() },
      body: form,
    });

    const data = await upstream.json();
    if (!upstream.ok) {
      logger.warn({ status: upstream.status, data }, "ERPNext upload_file error");
      return res.status(upstream.status).json({ success: false, message: JSON.stringify(data) });
    }

    res.json(data);
  } catch (err) {
    logger.error({ err: err.message, code: err.cause?.code }, "ERPNext upload proxy error");
    res.status(502).json({ success: false, message: err.message, code: err.cause?.code });
  }
});

// Proxy: submit career inquiry, then attach resume file to the created document
router.post("/erpnext/career-inquiry", express.json(), async (req, res) => {
  try {
    const { resume_file_url, resume_file_name, ...inquiryBody } = req.body;

    // Step 1: Submit the career inquiry
    const upstream = await fetch(
      `${FRAPPE_URL()}/api/method/erpnext.setup.doctype.career_inquiry.career_inquiry.submit_career_inquiry`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeader() },
        body: JSON.stringify(inquiryBody),
      }
    );

    const data = await upstream.json();
    if (!upstream.ok) {
      logger.warn({ status: upstream.status, data }, "ERPNext submit_career_inquiry error");
      return res.status(upstream.status).json({ success: false, message: JSON.stringify(data) });
    }

    const docName = data?.message?.name;

    // Step 2: If a file was uploaded, attach it to the created document
    if (docName && resume_file_url) {
      try {
        const attachRes = await fetch(`${FRAPPE_URL()}/api/resource/File`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...authHeader() },
          body: JSON.stringify({
            file_url: resume_file_url,
            file_name: resume_file_name || resume_file_url.split("/").pop(),
            attached_to_doctype: "Career Inquiry",
            attached_to_name: docName,
            attached_to_field: "resume_link",
            is_private: 0,
          }),
        });

        if (!attachRes.ok) {
          const attachErr = await attachRes.json().catch(() => ({}));
          logger.warn({ attachErr }, "ERPNext file attach failed (non-fatal)");
        } else {
          logger.info({ docName, resume_file_url }, "Resume attached to career inquiry");
        }
      } catch (attachErr) {
        logger.warn({ err: attachErr.message }, "ERPNext file attach error (non-fatal)");
      }
    }

    res.json(data);
  } catch (err) {
    logger.error({ err: err.message }, "ERPNext career inquiry proxy error");
    res.status(502).json({ success: false, message: err.message });
  }
});

export default router;
