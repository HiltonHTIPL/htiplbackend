import express from "express";
import fetch from "node-fetch";
import md5 from "md5";
import dotenv from "dotenv";
import cors from "cors";
import pino from "pino";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_FILE = path.join(__dirname, "logs/server.log");

const logger = pino({
  transport: {
    targets: [
      {
        target: "pino-pretty",
        options: { 
          colorize: true,
          translateTime: "SYS:yyyy-mm-dd HH:MM:ss.l",
        },
        level: "info",
      },
      {
        target: "pino-pretty",
        options: {
          destination: LOG_FILE,
          colorize: false,
          mkdir: true,
          translateTime: "SYS:yyyy-mm-dd HH:MM:ss.l",
        },
        level: "info",
      },
    ],
  },
});

dotenv.config();

const app = express();

// ✅ State for Dashboard
let stats = {
  success: 0,
  failed: 0,
  recentActivity: []
};

// ✅ Middleware
app.use(cors({
  origin: ["http://localhost:3000","https://staging.hephzibahtech.in","https://hephzibahtech.in"],
}));
app.use(express.json());

// ✅ ENV variables
const URL = process.env.VTIGER_URL;
const USERNAME = process.env.VTIGER_USERNAME;
const ACCESS_KEY = process.env.VTIGER_ACCESS_KEY;

// ✅ Health check
app.get("/", (req, res) => {
  res.send("Vtiger API Backend Running ✅");
});

// ✅ Create Lead API
app.post("/create-lead", async (req, res) => {
  try {
    const form = req.body;

    logger.info({ form }, "📩 Incoming Lead Submission");

    // 🔹 Step 1: Get Challenge Token
    const tokenRes = await fetch(
      `${URL}?operation=getchallenge&username=${USERNAME}`
    );
    const tokenData = await tokenRes.json();

    if (!tokenData.success) {
      logger.error({ error: tokenData }, "❌ Vtiger Challenge Error");
      return res.status(400).json(tokenData);
    }

    const token = tokenData.result.token;

    // 🔹 Step 2: Login
    const loginRes = await fetch(URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        operation: "login",
        username: USERNAME,
        accessKey: md5(token + ACCESS_KEY),
      }),
    });

    const loginData = await loginRes.json();

    if (!loginData.success) {
      logger.error({ error: loginData }, "❌ Vtiger Login Error");
      return res.status(400).json(loginData);
    }

    const session = loginData.result.sessionName;

    // 🔹 Step 3: Create Lead
    const createRes = await fetch(URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        operation: "create",
        sessionName: session,
        elementType: "Leads",
element: JSON.stringify({
  firstname: form.firstName,
  lastname: form.lastName,
  email: form.email,
  company: form.organization,
  title: form.role,
  description: form.message,
  leadsource: "Website",

  // ✅ Correct API field names (VERY IMPORTANT)
  mobile: form.mobileNumber,
  cf_leads_contactpreferance: form.contactPreference,
  cf_leads_orgtype: form.orgType,
  cf_leads_interest: form.interest,
  cf_leads_referral: form.referral,
  cf_leads_role:form.role,
})
      }),
    });

    const createData = await createRes.json();

if (!createData.success) {
  stats.failed++;
  stats.recentActivity.unshift({
    time: new Date().toISOString(),
    status: "Failed",
    detail: createData.error?.message || "Vtiger Error"
  });
  if (stats.recentActivity.length > 10) stats.recentActivity.pop();

  if (createData.error?.code === 409) {
    return res.json({
      success: false,
      message: "Lead already exists with this email",
    });
  }

  return res.status(400).json(createData);
}

    // ✅ Success
    stats.success++;
    stats.recentActivity.unshift({
      time: new Date().toISOString(),
      status: "Success",
      detail: `${form.firstName} ${form.lastName}`
    });
    if (stats.recentActivity.length > 10) stats.recentActivity.pop();

    logger.info({ result: createData.result }, "✅ Lead Created Successfully");

    res.json({
      success: true,
      message: "Lead created successfully",
      data: createData.result,
    });

  } catch (err) {
    stats.failed++;
    stats.recentActivity.unshift({
      time: new Date().toISOString(),
      status: "Error",
      detail: "Internal Server Error"
    });
    if (stats.recentActivity.length > 10) stats.recentActivity.pop();

    logger.error({ err }, "🔥 Server Error during Lead Creation");
    res.status(500).json({
      success: false,
      error: "Internal Server Error",
    });
  }
});

// ✅ Dashboard API
// 🔹 Helper: Parse logs for Historical CRM Stats
const getCRMStats = () => {
  let stats = {
    success: 0,
    failed: 0,
    activity: [],
    orgTypes: {},
    interests: {},
    errors: {},
    history: {} // success/fail by date
  };

  try {
    const logDir = path.join(__dirname, "logs");
    if (fs.existsSync(logDir)) {
      const files = fs.readdirSync(logDir).filter(f => f.startsWith("server") && f.endsWith(".log"));
      
      files.forEach(file => {
        const filePath = path.join(logDir, file);
        const logs = fs.readFileSync(filePath, "utf-8").split("\n");
        
        let capturingForm = false;
        let formBuffer = "";
        let currentTimestamp = "";

        logs.forEach(line => {
          const tsMatch = line.match(/^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3})\]/);
          if (tsMatch) {
            currentTimestamp = tsMatch[1];
            const logDate = currentTimestamp.split(" ")[0];
            if (!stats.history[logDate]) stats.history[logDate] = { success: 0, failed: 0 };

            if (line.includes("📩 Incoming Lead Submission")) {
              capturingForm = true;
              formBuffer = "";
            } else if (line.includes("✅ Lead Created Successfully")) {
              stats.success++;
              stats.history[logDate].success++;
              stats.activity.push({ time: new Date(currentTimestamp), status: "Success", detail: "Lead Captured" });
              capturingForm = false;
            } else if (line.includes("❌") || line.includes("🔥")) {
              stats.failed++;
              stats.history[logDate].failed++;
              const errorMsg = line.split("): ")[1] || "Execution Error";
              stats.errors[errorMsg] = (stats.errors[errorMsg] || 0) + 1;
              stats.activity.push({ time: new Date(currentTimestamp), status: "Failed", detail: errorMsg });
              capturingForm = false;
            }
          } else if (capturingForm) {
            if (line.trim().startsWith("form: {")) {
                formBuffer = "{";
            } else if (formBuffer) {
                formBuffer += line.trim();
                if (line.trim() === "}") {
                    try {
                        const form = JSON.parse(formBuffer);
                        if (form.orgType) stats.orgTypes[form.orgType] = (stats.orgTypes[form.orgType] || 0) + 1;
                        if (form.interest) stats.interests[form.interest] = (stats.interests[form.interest] || 0) + 1;
                    } catch(e) {}
                    capturingForm = false;
                    formBuffer = "";
                }
            }
          }
        });
      });
      stats.activity.sort((a, b) => b.time - a.time);
      stats.activity = stats.activity.slice(0, 10); // Show exactly 10 events
    }
  } catch (err) {
    logger.error({ err }, "❌ Error aggregating logs for dashboard");
  }
  return stats;
};

// ✅ Dashboard API (Version 4.1 - Compact Responsive Industrial)
app.get("/dashboard", (req, res) => {
  const stats = getCRMStats();
  const total = stats.success + stats.failed;
  const convRate = total > 0 ? ((stats.success / total) * 100).toFixed(1) : 0;

  const html = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>CRM Dashboard | HTIPL</title>
      <script src="https://cdn.tailwindcss.com"></script>
      <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;500;600;700&display=swap" rel="stylesheet">
      <style>
        :root { --primary: #ff7051; --secondary: #38bdf8; --bg: #f8fafc; --card: #ffffff; }
        body { font-family: 'Outfit', sans-serif; background: var(--bg); color: #1e293b; letter-spacing: -0.01em; }
        
        ::-webkit-scrollbar { width: 4px; height: 4px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: #e2e8f0; border-radius: 20px; }

        .card { background: var(--card); border-radius: 1.5rem; box-shadow: 0 4px 20px -5px rgba(0,0,0,0.03); border: 1px solid rgba(0,0,0,0.01); }
        .btn-coral { background: var(--primary); color: white; border-radius: 1rem; transition: all 0.2s; }
        
        .stat-circle { position: relative; width: 68px; height: 68px; border-radius: 50%; background: conic-gradient(var(--secondary) ${convRate}%, #f1f5f9 0); }
        .stat-circle::after { content: '${convRate}%'; position: absolute; inset: 8px; background: white; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 0.75rem; }
      </style>
      <script>setTimeout(() => window.location.reload(), 30000);</script>
    </head>
    <body class="p-3 md:p-6 min-h-screen">
      <div class="max-w-[1280px] mx-auto space-y-4">
        
        <!-- Header Bar (Clean) -->
        <header class="flex items-center justify-between px-2">
           <div class="flex items-center gap-3">
              <div class="w-8 h-8 bg-slate-900 rounded-xl flex items-center justify-center text-white text-xs font-black">HT</div>
              <h1 class="text-base font-bold tracking-tight">HTIPL <span class="text-slate-400">Insights</span></h1>
           </div>
           
           <div class="flex items-center gap-4">
              <div class="flex items-center gap-3">
                 <div class="text-right hidden sm:block">
                   <p class="text-[10px] font-bold leading-none">Admin Control</p>
                   <p class="text-[8px] text-emerald-500 font-black uppercase tracking-widest leading-loose">System Live</p>
                 </div>
                 <div class="w-8 h-8 bg-slate-100 rounded-full border border-white shadow-sm overflow-hidden flex items-center justify-center">
                    <img src="https://ui-avatars.com/api/?name=HT&background=ff7051&color=fff" class="w-full h-full"/>
                 </div>
              </div>
           </div>
        </header>

        <!-- Main Fluid Grid -->
        <div class="grid grid-cols-1 md:grid-cols-12 gap-4">
           
           <!-- Hero Section (Mini welcome) -->
           <div class="md:col-span-8 card p-6 flex flex-col justify-center bg-white border-none min-h-[160px]">
              <div class="flex items-center gap-2 mb-2">
                 <span class="text-2xl font-black">${new Date().getDate()}</span>
                 <div class="text-[8px] font-black uppercase text-slate-400 leading-tight">
                    ${new Date().toLocaleString('default', { month: 'short' })} ${new Date().getFullYear()}
                 </div>
              </div>
              <h2 class="text-2xl font-bold tracking-tight text-slate-900 leading-none">Industrial CRM Analytics <span class="text-slate-300 font-medium">v4.1</span></h2>
              <p class="text-slate-400 text-xs mt-2 font-medium">Monitoring lead intake across all historical logs. Service status is <span class="text-emerald-500">online</span>.</p>
           </div>

           <!-- Mini Stats (Right of Hero) -->
           <div class="md:col-span-4 grid grid-cols-2 gap-4">
              <div class="card p-4 flex flex-col items-center justify-center gap-2">
                 <p class="text-[8px] font-black uppercase tracking-widest text-slate-400">Reliability</p>
                 <div class="stat-circle"></div>
              </div>
              <div class="card p-4 flex flex-col items-center justify-center text-center">
                 <p class="text-[8px] font-black uppercase tracking-widest text-slate-400">Total Failed</p>
                 <p class="text-xl font-black text-rose-500 mt-1">${stats.failed}</p>
                 <p class="text-[7px] text-rose-300 font-bold uppercase">Exceptions</p>
              </div>
           </div>

           <!-- Main Lead Stream (Left column - wider) -->
           <div class="md:col-span-7 space-y-4">
              <div class="card p-6 min-h-[460px] flex flex-col">
                 <div class="flex items-center justify-between mb-4">
                    <h3 class="text-sm font-bold tracking-tight">Lead Activity Stream</h3>
                    <span class="text-[8px] font-black text-slate-300 uppercase tracking-widest">Global Log Buffer</span>
                 </div>
                 
                 <div class="flex-1 overflow-y-auto pr-1 space-y-2 max-h-[400px]">
                    ${stats.activity.length === 0 ? '<div class="h-full flex items-center justify-center text-slate-300 text-[10px] uppercase font-bold">Scanning log archives...</div>' : 
                      stats.activity.map(act => `
                       <div class="flex items-center p-3 hover:bg-slate-50 rounded-2xl transition-all gap-3 border border-transparent hover:border-slate-100">
                          <div class="w-7 h-7 rounded-lg ${act.status === 'Success' ? 'bg-emerald-50 text-emerald-500' : 'bg-rose-50 text-rose-500'} flex items-center justify-center text-[10px] font-black">
                             ${act.status === 'Success' ? '✓' : '!'}
                          </div>
                          <div class="flex-1 min-w-0">
                             <p class="text-[11px] font-bold text-slate-700 truncate">${act.detail}</p>
                             <p class="text-[8px] text-slate-400 font-medium uppercase truncate">${new Date(act.time).toLocaleString()}</p>
                          </div>
                       </div>
                    `).join('')}
                 </div>
              </div>
           </div>

           <!-- Multi-Insights (Right column - narrow side) -->
           <div class="md:col-span-5 space-y-4">
              <!-- Org Map -->
              <div class="card p-6">
                 <h3 class="text-[9px] font-black uppercase tracking-widest text-slate-400 mb-4">Target Demographics</h3>
                 <div class="space-y-4">
                    ${Object.entries(stats.orgTypes).length === 0 ? '<p class="text-center py-4 text-[9px] font-bold text-slate-300">Awaiting CRM Intake...</p>' : 
                      Object.entries(stats.orgTypes).sort((a,b)=>b[1]-a[1]).slice(0, 4).map(([type, count]) => `
                      <div class="space-y-1">
                         <div class="flex justify-between text-[9px] font-bold">
                            <span class="text-slate-600">${type}</span>
                            <span class="text-slate-400 font-black">${count}</span>
                         </div>
                         <div class="h-1 w-full bg-slate-50 rounded-full overflow-hidden">
                            <div class="h-full bg-sky-400 rounded-full" style="width: ${(count/stats.success * 100).toFixed(0)}%"></div>
                         </div>
                      </div>
                    `).join('')}
                 </div>
              </div>

              <!-- Interest Indexing -->
              <div class="card p-6">
                 <h3 class="text-[9px] font-black uppercase tracking-widest text-slate-400 mb-4">Demand Index</h3>
                 <div class="space-y-4">
                    ${Object.entries(stats.interests).length === 0 ? '<p class="text-center py-4 text-[9px] font-bold text-slate-300">Indexing Interest Points...</p>' : 
                      Object.entries(stats.interests).sort((a,b)=>b[1]-a[1]).slice(0, 4).map(([type, count]) => `
                      <div class="space-y-1">
                         <div class="flex justify-between text-[9px] font-bold">
                            <span class="text-slate-600 truncate max-w-[140px]">${type}</span>
                            <span class="text-slate-400 font-black">${count}</span>
                         </div>
                         <div class="h-1 w-full bg-slate-100 rounded-full overflow-hidden">
                            <div class="h-full bg-indigo-400 rounded-full" style="width: ${(count/stats.success * 100).toFixed(0)}%"></div>
                         </div>
                      </div>
                    `).join('')}
                 </div>
              </div>

              <!-- History Stats (Compact) -->
              <div class="card p-6 bg-slate-50/40 border-slate-100">
                 <div class="flex items-center gap-3">
                    <div class="w-8 h-8 bg-white rounded-xl flex items-center justify-center shadow-sm text-sky-500 font-bold text-xs uppercase tracking-tighter">Day</div>
                    <div>
                       <p class="text-[9px] font-black uppercase tracking-widest text-slate-500 leading-none">Logs Indexed</p>
                       <p class="text-sm font-black text-slate-900">${Object.keys(stats.history).length} Operational Days</p>
                    </div>
                 </div>
              </div>
           </div>

        </div>

        <footer class="flex justify-center items-center py-2 opacity-30">
           <p class="text-[7px] font-black text-slate-400 uppercase tracking-[0.6em]">HTIPL CRM INSIGHTS • VERSION 4.1 • PRODUCTION READY</p>
        </footer>

      </div>
    </body>
    </html>
  `;

  res.send(html);
});

// ✅ Start Server (Updated to 5005 to avoid conflicts)
const PORT = process.env.PORT || 5000;
const server = app.listen(PORT, () => {
  logger.info(`🚀 HTIPL CRM Server is LIVE on http://localhost:${PORT}`);
  console.log(`[STABILITY] Keep-alive active. Port: ${PORT}`);
});

// Explicit handle for unhandled rejections to prevent silent exits
process.on('unhandledRejection', (reason, promise) => {
  logger.error({ reason, promise }, '💥 Unhandled Rejection');
});

// Heartbeat to keep the event loop active
setInterval(() => {}, 1000 * 60 * 60); // 1 hour tick