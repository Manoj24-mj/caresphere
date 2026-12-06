const hospitalRepository = require("../repositories/hospitalRepository");
const doctorRepository = require("../repositories/doctorRepository");
const bloodBankRepository = require("../repositories/bloodBankRepository");
const medicineRepository = require("../repositories/medicineRepository");
const ambulanceRepository = require("../repositories/ambulanceRepository");
const cityRepository = require("../repositories/cityRepository");
const { success, error } = require("../utils/response");

const QUICK_ACTION_INTENTS = new Set([
  "hospitals",
  "beds",
  "doctors",
  "medicines",
  "blood",
  "ambulances",
  "records",
  "help"
]);

function detectIntent(message, quickAction) {
  if (quickAction && QUICK_ACTION_INTENTS.has(String(quickAction).toLowerCase())) {
    return String(quickAction).toLowerCase();
  }
  const q = String(message || "").toLowerCase();
  if (/(\b108\b|\b112\b|ambulance|sos|emergency|trauma|cardiac|chest pain|dispatch)/i.test(q)) {
    return "ambulances";
  }
  if (/(\bbet\b|\bbeds\b|\bicu\b|ventilator|oxygen|bed availability|ward)/i.test(q)) {
    return "beds";
  }
  if (/(\bdoctor\b|\bdoctors\b|specialist|physician|cardiologist|neurologist|pediatrician|opd|appointment)/i.test(q)) {
    return "doctors";
  }
  if (/(\bblood\b|platelet|plasma|a\+|b\+|o\+|ab\+|o-|a-|b-|ab-|transfusion)/i.test(q)) {
    return "blood";
  }
  if (/(\bmedicine\b|\bmedicines\b|drug|tablet|pharmacy|jan aushadhi|paracetamol|insulin|metformin|stock)/i.test(q)) {
    return "medicines";
  }
  if (/(\bhospital\b|\bhospitals\b|clinic|emergency room|nearby)/i.test(q)) {
    return "hospitals";
  }
  if (/(record|health vault|prescription|lab report|access pass|privacy|consent)/i.test(q)) {
    return "records";
  }
  if (/(help|guide|walkthrough|how to|tutorial)/i.test(q)) {
    return "help";
  }
  return "overview";
}

function extractBloodGroupHint(message) {
  const match = String(message || "").toUpperCase().match(/\b(AB|A|B|O)\s*([+-])\b/);
  if (!match) return "All";
  return `${match[1]}${match[2]}`;
}

function extractMedicineSearchTerm(message) {
  const cleaned = String(message || "")
    .replace(/\b(check|find|search|where|available|availability|medicine|medicines|tablet|drug|in|near|stock|for|the|me|is|are|please)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length >= 3 && cleaned.length <= 40 ? cleaned : "";
}

/**
 * Grounded CareSphere Assistant Query Handler
 * POST /api/chat
 * Queries verified PostgreSQL registries directly and never fabricates live telemetry.
 */
async function handleChatQuery(req, res, next) {
  try {
    const rawMessage = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    const quickAction = typeof req.body?.quickAction === "string" ? req.body.quickAction.trim() : "";
    const cityId = typeof req.body?.cityId === "string" && req.body.cityId.trim()
      ? req.body.cityId.trim().toLowerCase()
      : "bengaluru";

    if (!rawMessage && !quickAction) {
      return error(res, "A message or quickAction is required.", 400);
    }
    if (rawMessage.length > 500) {
      return error(res, "Message must not exceed 500 characters.", 400);
    }

    const city = await cityRepository.getCityById(cityId);
    const cityLabel = city ? `${city.name}, ${city.state}` : cityId;
    const intent = detectIntent(rawMessage, quickAction);

    if (city && city.status !== "active") {
      return success(res, {
        intent,
        cityId,
        grounded: true,
        source: "postgresql_registry",
        reply: `${cityLabel} is currently onboarding into the CareSphere registry, so live hospital/bed figures are not active there yet. You can switch to Bengaluru for active registry data or dial 108 / 112 for urgent emergencies.`,
        items: [],
        suggestedRoute: "hospitals",
        actionLabel: "View City Hospitals"
      }, "CareSphere assistant guidance generated.");
    }

    if (intent === "hospitals") {
      const hospitals = await hospitalRepository.listHospitals({ city: cityId });
      const top = hospitals.slice(0, 3);
      return success(res, {
        intent,
        cityId,
        grounded: true,
        source: "postgresql_registry",
        reply: top.length > 0
          ? `Found ${hospitals.length} verified hospital(s) in ${cityLabel}: ${top.map(h => `${h.name} (${h.hospitalType}, ${h.distanceKm} km, General beds: ${h.beds?.General?.[0] ?? "?"}/${h.beds?.General?.[1] ?? "?"}, ICU: ${h.beds?.ICU?.[0] ?? "?"}/${h.beds?.ICU?.[1] ?? "?"})`).join("; ")}.`
          : `No active hospitals were returned for ${cityLabel} in the registry.`,
        items: top.map(h => ({
          id: h.id,
          title: h.name,
          meta: `${h.locationArea} · ${h.distanceKm} km · 24x7: ${h.emergency24x7 ? "Yes" : "No"}`
        })),
        suggestedRoute: "hospitals",
        actionLabel: "Open Hospitals Directory"
      }, "CareSphere assistant hospital lookup complete.");
    }

    if (intent === "beds") {
      const beds = await hospitalRepository.listBedAvailability({ city: cityId });
      const icuRows = beds.filter(b => b.category === "ICU" || b.category === "General").slice(0, 4);
      const totalAvail = beds.reduce((sum, b) => sum + Number(b.available || 0), 0);
      return success(res, {
        intent,
        cityId,
        grounded: true,
        source: "postgresql_registry",
        reply: beds.length > 0
          ? `CareSphere PostgreSQL registry shows ${totalAvail} total available beds across ${beds.length} category entries in ${cityLabel}. Key capacity: ${icuRows.map(b => `${b.hospitalName} (${b.category}: ${b.available}/${b.total})`).join("; ")}. Confirm critical admissions directly with the hospital.`
          : `No bed inventory records are currently registered for ${cityLabel}.`,
        items: icuRows.map(b => ({
          id: b.hospitalId,
          title: `${b.hospitalName} — ${b.category}`,
          meta: `${b.available} of ${b.total} available (${b.status})`
        })),
        suggestedRoute: "beds",
        actionLabel: "Check All Beds"
      }, "CareSphere assistant bed lookup complete.");
    }

    if (intent === "doctors") {
      const doctors = await doctorRepository.listDoctors({ city: cityId });
      const top = doctors.slice(0, 3);
      return success(res, {
        intent,
        cityId,
        grounded: true,
        source: "postgresql_registry",
        reply: top.length > 0
          ? `There are ${doctors.length} verified doctor(s) registered in ${cityLabel}, including ${top.map(d => `${d.name} (${d.specialty} · ${d.facility})`).join("; ")}.`
          : `No doctors were returned for ${cityLabel} in the registry.`,
        items: top.map(d => ({
          id: d.id,
          title: `${d.name} (${d.specialty})`,
          meta: `${d.facility} · ${d.workingHours} · ${d.status}`
        })),
        suggestedRoute: "doctors",
        actionLabel: "Browse Doctors Directory"
      }, "CareSphere assistant doctor lookup complete.");
    }

    if (intent === "medicines") {
      const queryTerm = extractMedicineSearchTerm(rawMessage);
      let meds = await medicineRepository.listMedicines({ city: cityId, query: queryTerm || undefined });
      if (meds.length === 0 && queryTerm) {
        meds = await medicineRepository.listMedicines({ city: cityId });
      }
      const top = meds.slice(0, 3);
      return success(res, {
        intent,
        cityId,
        grounded: true,
        source: "postgresql_registry",
        reply: top.length > 0
          ? `Registry medicine inventory in ${cityLabel} includes ${meds.length} entry/entries: ${top.map(m => `${m.name} ${m.strength} (${m.availability} at ${m.provider})`).join("; ")}.`
          : `No matching medicines are listed in the ${cityLabel} registry right now.`,
        items: top.map(m => ({
          id: m.id,
          title: `${m.name} ${m.strength}`,
          meta: `${m.availability} · ${m.provider} (${m.location})`
        })),
        suggestedRoute: "medicines",
        actionLabel: "Search Medicines & Pharmacies"
      }, "CareSphere assistant medicine lookup complete.");
    }

    if (intent === "blood") {
      const groupHint = extractBloodGroupHint(rawMessage);
      const stock = await bloodBankRepository.listBloodInventory({ city: cityId, group: groupHint });
      const top = stock.slice(0, 4);
      return success(res, {
        intent,
        cityId,
        grounded: true,
        source: "postgresql_registry",
        reply: top.length > 0
          ? `Blood bank stock recorded in ${cityLabel}${groupHint !== "All" ? ` for ${groupHint}` : ""}: ${top.map(b => `${b.group} at ${b.facility} (${b.units} units · ${b.status})`).join("; ")}. Please confirm emergency units with the blood bank directly.`
          : `No blood stock entries matched your query in ${cityLabel}.`,
        items: top.map(b => ({
          id: b.id,
          title: `${b.group} — ${b.facility}`,
          meta: `${b.units} units · ${b.status} · ${b.phone}`
        })),
        suggestedRoute: "blood",
        actionLabel: "Open Blood Stock"
      }, "CareSphere assistant blood lookup complete.");
    }

    if (intent === "ambulances") {
      const units = await ambulanceRepository.listAmbulances({ city: cityId });
      const avail = units.filter(u => u.status === "AVAILABLE");
      const top = (avail.length > 0 ? avail : units).slice(0, 3);
      return success(res, {
        intent,
        cityId,
        grounded: true,
        source: "postgresql_registry",
        reply: `For life-threatening emergencies, call 108 (National Ambulance) or 112 immediately. In ${cityLabel}, the registry lists ${avail.length} of ${units.length} ambulance unit(s) marked available (${top.map(u => `${u.id} · ${u.type} · ETA ~${u.etaMinutes} min`).join("; ")}). You can submit a dispatch request on the Ambulance page.`,
        items: top.map(u => ({
          id: u.id,
          title: `${u.id} (${u.type})`,
          meta: `${u.provider} · ETA ~${u.etaMinutes} min · ${u.status}`
        })),
        suggestedRoute: "ambulances",
        actionLabel: "Open Ambulance Dispatch"
      }, "CareSphere assistant ambulance guidance complete.");
    }

    if (intent === "records") {
      return success(res, {
        intent,
        cityId,
        grounded: true,
        source: "postgresql_registry",
        reply: "Your Health Vault stores diagnoses, prescriptions, lab summaries, encrypted uploaded PDF/PNG/JPG documents, and time-limited 6-digit doctor access passes under strict patient ownership control. Open Medical Records to view grants, revoke clinician access, or review access history.",
        items: [],
        suggestedRoute: "records",
        actionLabel: "Open Health Vault"
      }, "CareSphere assistant vault guidance complete.");
    }

    if (intent === "help") {
      return success(res, {
        intent,
        cityId,
        grounded: true,
        source: "postgresql_registry",
        reply: "CareSphere connects hospitals, bed counts, doctors, blood banks, Jan Aushadhi pharmacies, ambulances, and your private Health Vault. You can use the quick action buttons below to query verified records or open the interactive Help Center.",
        items: [],
        suggestedRoute: "help",
        actionLabel: "Open Help Center"
      }, "CareSphere assistant help summary ready.");
    }

    return success(res, {
      intent: "overview",
      cityId,
      grounded: true,
      source: "postgresql_registry",
      reply: `I am the CareSphere Assistant connected to the ${cityLabel} PostgreSQL registry. Ask me to find nearby hospitals, check General/ICU beds, browse doctors, look up medicines or Jan Aushadhi pharmacies, inspect blood stock, or assist with ambulance dispatch (dial 108 / 112 for critical emergencies).`,
      items: [],
      suggestedRoute: null,
      actionLabel: null
    }, "CareSphere assistant overview ready.");
  } catch (err) {
    next(err);
  }
}

module.exports = {
  handleChatQuery,
  detectIntent
};
