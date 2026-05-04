import db from "../config/database.js";
import logger from "../utils/logger.js";

export const getJobRoles = async (req, res) => {
  try {
    const [rows] = await db.query(
      "SELECT id, title, type, location, description, tags FROM jobroles WHERE is_active = TRUE ORDER BY created_at ASC"
    );

    const roles = rows.map((r) => ({
      ...r,
      tags: typeof r.tags === "string" ? JSON.parse(r.tags) : r.tags,
    }));

    res.json({ success: true, data: roles });
  } catch (error) {
    logger.error({ err: error.message }, "❌ Failed to fetch job roles");
    res.status(500).json({ success: false, error: "Failed to fetch job roles" });
  }
};
