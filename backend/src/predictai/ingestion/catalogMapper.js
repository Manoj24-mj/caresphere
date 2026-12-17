"use strict";

/**
 * CareSphere PredictAI — Dynamic Disease Taxonomy & Indian Geographic Mapper
 *
 * IMPORTANT: Diseases are NEVER limited to a fixed list. Any valid surveillance dataset
 * can introduce additional diseases and categories dynamically via `resolveDiseaseSpec`.
 */

const KNOWN_CATEGORY_PATTERNS = [
  { category: "VECTOR_BORNE", regex: /\b(dengue|malaria|chikungunya|chik|japanese encephalitis|je\b|zika|filaria|kala[- ]?azar|scrub typhus|kfd|kyasanur)\b/i },
  { category: "WATERBORNE", regex: /\b(diarrh|acute diarrh|add\b|cholera|typhoid|enteric fever|hepatitis [ae]|leptospir|dysentery|gastroenterit)\b/i },
  { category: "FOODBORNE", regex: /\b(food poison|salmonell|botul|shigell|listeri)\b/i },
  { category: "RESPIRATORY", regex: /\b(influenza|flu\b|ili\b|sari\b|covid|rsv|pneumonia|bronchiolit|ari\b|tuberculosis|tb\b|diphtheria|pertussis)\b/i },
  { category: "VACCINE_PREVENTABLE", regex: /\b(measles|rubella|chickenpox|varicella|mumps|polio|tetanus|hepatitis b|rotavirus)\b/i },
  { category: "ENDEMIC", regex: /\b(kfd|kyasanur forest|scrub typhus|nipah|anthrax)\b/i }
];

const DISEASE_DISPLAY_SYNONYMS = {
  dengue: {
    canonicalCode: "dengue",
    displayName: "Dengue",
    category: "VECTOR_BORNE",
    transmissionRoute: "Aedes mosquito vector",
    climateDrivers: ["Post-rainfall stagnant water", "Warm ambient temperatures (22–34°C)", "High relative humidity"],
    warningSigns: ["High fever with severe headache or pain behind eyes", "Persistent vomiting or abdominal pain", "Bleeding gums/nose, red spots (petechiae), or sudden fatigue"]
  },
  chikungunya: {
    canonicalCode: "chikungunya",
    displayName: "Chikungunya",
    category: "VECTOR_BORNE",
    transmissionRoute: "Aedes mosquito vector",
    climateDrivers: ["Monsoon and post-monsoon mosquito breeding", "Warm humid weather"],
    warningSigns: ["Sudden fever with severe joint pain/swelling", "Skin rash or persistent weakness", "Neurological symptoms or dehydration in infants/elderly"]
  },
  malaria: {
    canonicalCode: "malaria",
    displayName: "Malaria",
    category: "VECTOR_BORNE",
    transmissionRoute: "Anopheles mosquito vector",
    climateDrivers: ["Rainfall pools and waterlogging", "Moderate-to-high humidity"],
    warningSigns: ["Cyclical fever with chills and sweating", "Confusion, severe anaemia, yellowing eyes, or breathing difficulty"]
  },
  acute_diarrhoeal_disease: {
    canonicalCode: "acute_diarrhoeal_disease",
    displayName: "Acute Diarrhoeal Disease (ADD)",
    category: "WATERBORNE",
    transmissionRoute: "Contaminated water or food (faecal-oral)",
    climateDrivers: ["Heavy rainfall runoff / flooding", "Summer heat accelerating bacterial spoilage"],
    warningSigns: ["Unable to keep fluids down", "Sunken eyes, dry mouth, minimal/no urine for >6–8h", "Blood in stool or persistent high fever"]
  },
  typhoid: {
    canonicalCode: "typhoid",
    displayName: "Typhoid / Enteric Fever",
    category: "WATERBORNE",
    transmissionRoute: "Contaminated drinking water and street/unwashed food",
    climateDrivers: ["Monsoon contamination", "Warm weather"],
    warningSigns: ["Step-wise rising prolonged fever (>3 days)", "Severe abdominal tenderness, headache, or confusion"]
  },
  leptospirosis: {
    canonicalCode: "leptospirosis",
    displayName: "Leptospirosis",
    category: "WATERBORNE",
    transmissionRoute: "Contact with floodwater/soil contaminated by animal urine",
    climateDrivers: ["Urban waterlogging & heavy monsoon rain"],
    warningSigns: ["High fever with calf muscle pain and red eyes", "Jaundice, reduced urine output, or shortness of breath"]
  },
  influenza_ili: {
    canonicalCode: "influenza_ili",
    displayName: "Influenza / Respiratory Illness (ILI)",
    category: "RESPIRATORY",
    transmissionRoute: "Respiratory droplets & aerosols",
    climateDrivers: ["Cooler nights, seasonal temperature swings, indoor crowding"],
    warningSigns: ["Fast or labored breathing, chest pain", "Persistent high fever or confusion", "Bluish lips or severe lethargy in children/elderly"]
  },
  tuberculosis: {
    canonicalCode: "tuberculosis",
    displayName: "Tuberculosis (TB)",
    category: "RESPIRATORY",
    transmissionRoute: "Airborne respiratory aerosols",
    climateDrivers: ["Crowded poorly ventilated indoor settings", "Socioeconomic vulnerability"],
    warningSigns: ["Cough lasting >2 weeks, blood in sputum", "Night sweats, unexplained weight loss, persistent evening fever"]
  }
};

function toCanonicalCode(rawName) {
  const cleaned = String(rawName || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 75);
  return cleaned || "unspecified_condition";
}

function inferDiseaseCategory(diseaseName, explicitCategory = "") {
  const validCategories = new Set([
    "VECTOR_BORNE",
    "WATERBORNE",
    "FOODBORNE",
    "RESPIRATORY",
    "COMMUNICABLE",
    "ENDEMIC",
    "VACCINE_PREVENTABLE",
    "OTHER"
  ]);
  const upperExplicit = String(explicitCategory || "").trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (validCategories.has(upperExplicit)) return upperExplicit;

  const text = String(diseaseName || "");
  for (const rule of KNOWN_CATEGORY_PATTERNS) {
    if (rule.regex.test(text)) return rule.category;
  }
  return "COMMUNICABLE";
}

/**
 * Dynamically maps ANY disease name from any ingested dataset into a canonical DiseaseCatalog record.
 */
function resolveDiseaseSpec(rawDiseaseName, { category = "", transmissionRoute = "", description = "" } = {}) {
  const raw = String(rawDiseaseName || "").trim();
  const code = toCanonicalCode(raw);

  // Alias matching for common variations in IDSP / Kaggle / WHO sheets
  let aliasKey = code;
  if (code === "chik" || code === "chikungunya_fever") aliasKey = "chikungunya";
  else if (code === "add" || code === "acute_diarrheal_disease" || code === "diarrhea" || code === "diarrhoea") aliasKey = "acute_diarrhoeal_disease";
  else if (code === "flu" || code === "ili" || code === "influenza" || code === "influenza_respiratory_illness_ili") aliasKey = "influenza_ili";
  else if (code === "tb" || code === "pulmonary_tuberculosis") aliasKey = "tuberculosis";
  else if (code === "typhoid_fever" || code === "enteric_fever") aliasKey = "typhoid";

  if (DISEASE_DISPLAY_SYNONYMS[aliasKey]) {
    return DISEASE_DISPLAY_SYNONYMS[aliasKey];
  }

  return {
    canonicalCode: aliasKey,
    displayName: raw || aliasKey.replace(/_/g, " "),
    category: inferDiseaseCategory(raw, category),
    transmissionRoute: transmissionRoute || "Dataset-reported public health condition",
    climateDrivers: ["Review ingested dataset documentation for local climate or environmental associations"],
    warningSigns: ["Seek qualified clinical evaluation for persistent fever, dehydration, breathing difficulty, or worsening symptoms"]
  };
}

// Official Karnataka districts (31 districts + BBMP civic zone) for strict Admin2 surveillance normalization
const KARNATAKA_DISTRICT_ALIASES = {
  "bagalkot": { cityId: null, state: "Karnataka", district: "Bagalkote" },
  "bagalkote": { cityId: null, state: "Karnataka", district: "Bagalkote" },
  "ballari": { cityId: null, state: "Karnataka", district: "Ballari" },
  "bellary": { cityId: null, state: "Karnataka", district: "Ballari" },
  "belagavi": { cityId: null, state: "Karnataka", district: "Belagavi" },
  "belgaum": { cityId: null, state: "Karnataka", district: "Belagavi" },
  "bangaluru urban": { cityId: "bengaluru", state: "Karnataka", district: "Bengaluru Urban" },
  "bengaluru urban": { cityId: "bengaluru", state: "Karnataka", district: "Bengaluru Urban" },
  "bengaluru": { cityId: "bengaluru", state: "Karnataka", district: "Bengaluru Urban" },
  "bangalore": { cityId: "bengaluru", state: "Karnataka", district: "Bengaluru Urban" },
  "bangalore urban": { cityId: "bengaluru", state: "Karnataka", district: "Bengaluru Urban" },
  "bbmp": { cityId: "bengaluru", state: "Karnataka", district: "Bengaluru Urban (BBMP)" },
  "bengaluru urban (bbmp)": { cityId: "bengaluru", state: "Karnataka", district: "Bengaluru Urban (BBMP)" },
  "bengaluru rural": { cityId: null, state: "Karnataka", district: "Bengaluru Rural" },
  "bangaluru rural": { cityId: null, state: "Karnataka", district: "Bengaluru Rural" },
  "bangalore rural": { cityId: null, state: "Karnataka", district: "Bengaluru Rural" },
  "bidar": { cityId: null, state: "Karnataka", district: "Bidar" },
  "chamarajanagar": { cityId: null, state: "Karnataka", district: "Chamarajanagar" },
  "chamarajnagar": { cityId: null, state: "Karnataka", district: "Chamarajanagar" },
  "chikkaballapura": { cityId: null, state: "Karnataka", district: "Chikkaballapura" },
  "chikballapur": { cityId: null, state: "Karnataka", district: "Chikkaballapura" },
  "chikkamagaluru": { cityId: null, state: "Karnataka", district: "Chikkamagaluru" },
  "chikmagalur": { cityId: null, state: "Karnataka", district: "Chikkamagaluru" },
  "chickmagalur": { cityId: null, state: "Karnataka", district: "Chikkamagaluru" },
  "chitradurga": { cityId: null, state: "Karnataka", district: "Chitradurga" },
  "dakshina kannada": { cityId: null, state: "Karnataka", district: "Dakshina Kannada" },
  "davanagere": { cityId: null, state: "Karnataka", district: "Davanagere" },
  "davangere": { cityId: null, state: "Karnataka", district: "Davanagere" },
  "dharwad": { cityId: null, state: "Karnataka", district: "Dharwad" },
  "gadag": { cityId: null, state: "Karnataka", district: "Gadag" },
  "hassan": { cityId: null, state: "Karnataka", district: "Hassan" },
  "haveri": { cityId: null, state: "Karnataka", district: "Haveri" },
  "kalaburagi": { cityId: null, state: "Karnataka", district: "Kalaburagi" },
  "gulbarga": { cityId: null, state: "Karnataka", district: "Kalaburagi" },
  "kodagu": { cityId: null, state: "Karnataka", district: "Kodagu" },
  "kolar": { cityId: null, state: "Karnataka", district: "Kolar" },
  "koppal": { cityId: null, state: "Karnataka", district: "Koppal" },
  "koppala": { cityId: null, state: "Karnataka", district: "Koppal" },
  "mandya": { cityId: null, state: "Karnataka", district: "Mandya" },
  "mysuru": { cityId: "mysuru", state: "Karnataka", district: "Mysuru" },
  "mysore": { cityId: "mysuru", state: "Karnataka", district: "Mysuru" },
  "raichur": { cityId: null, state: "Karnataka", district: "Raichur" },
  "ramanagar": { cityId: null, state: "Karnataka", district: "Ramanagara" },
  "ramanagara": { cityId: null, state: "Karnataka", district: "Ramanagara" },
  "shivamogga": { cityId: null, state: "Karnataka", district: "Shivamogga" },
  "shimoga": { cityId: null, state: "Karnataka", district: "Shivamogga" },
  "tumakuru": { cityId: null, state: "Karnataka", district: "Tumakuru" },
  "tumkur": { cityId: null, state: "Karnataka", district: "Tumakuru" },
  "udupi": { cityId: null, state: "Karnataka", district: "Udupi" },
  "uttara kannada": { cityId: null, state: "Karnataka", district: "Uttara Kannada" },
  "vijayanagara": { cityId: null, state: "Karnataka", district: "Vijayanagara" },
  "vijayapura": { cityId: null, state: "Karnataka", district: "Vijayapura" },
  "bijapur": { cityId: null, state: "Karnataka", district: "Vijayapura" },
  "yadgir": { cityId: null, state: "Karnataka", district: "Yadgir" }
};

const KARNATAKA_OFFICIAL_DISTRICTS = Object.freeze(
  Array.from(new Set(Object.values(KARNATAKA_DISTRICT_ALIASES).map(v => v.district))).sort()
);

const NATIONAL_INDIA_ALIASES = new Set([
  "india",
  "india (national)",
  "india national",
  "national",
  "national (ind)",
  "all india",
  "ind",
  "admin0"
]);

// Normalizes Karnataka districts and CareSphere baseline cities cleanly
const DISTRICT_CITY_ALIASES = {
  ...KARNATAKA_DISTRICT_ALIASES,
  "mumbai": { cityId: "mumbai", state: "Maharashtra", district: "Mumbai City" },
  "mumbai city": { cityId: "mumbai", state: "Maharashtra", district: "Mumbai City" },
  "delhi": { cityId: "delhi", state: "Delhi", district: "Central Delhi" },
  "central delhi": { cityId: "delhi", state: "Delhi", district: "Central Delhi" },
  "chennai": { cityId: "chennai", state: "Tamil Nadu", district: "Chennai" },
  "hyderabad": { cityId: "hyderabad", state: "Telangana", district: "Hyderabad" }
};

function isNationalIndiaScope({ area = "", state = "", district = "", scope = "" } = {}) {
  const sScope = String(scope || "").trim().toUpperCase();
  if (sScope === "NATIONAL" || sScope === "ADMIN0") return true;
  const sState = String(state || "").trim().toLowerCase().replace(/\s+/g, " ");
  const sArea = String(area || district || "").trim().toLowerCase().replace(/\s+/g, " ");
  return NATIONAL_INDIA_ALIASES.has(sState) || NATIONAL_INDIA_ALIASES.has(sArea);
}

function resolveKarnatakaDistrict(rawDistrict = "") {
  const key = String(rawDistrict || "").trim().toLowerCase().replace(/\s+/g, " ");
  return KARNATAKA_DISTRICT_ALIASES[key] || null;
}

function resolveGeographicScopeMeta({ state = "", district = "", cityId = null } = {}) {
  if (!cityId && isNationalIndiaScope({ state, district })) {
    return {
      geographicScope: "NATIONAL",
      adminLevel: "Admin0",
      scopeLabel: "India National (Admin0 — not city/district-specific)"
    };
  }
  return {
    geographicScope: "DISTRICT",
    adminLevel: "Admin2",
    scopeLabel: `${district || "District"}, ${state || "Karnataka"} (District · Admin2)`
  };
}

function normalizeGeography({ area = "", state = "", district = "", cityId = null, scope = "" }) {
  if (isNationalIndiaScope({ area, state, district, scope })) {
    return {
      cityId: null,
      state: "India",
      district: "India (National)",
      geographicScope: "NATIONAL",
      adminLevel: "Admin0"
    };
  }
  const areaClean = String(area || district || "").trim();
  const key = areaClean.toLowerCase().replace(/\s+/g, " ");
  if (DISTRICT_CITY_ALIASES[key]) {
    const match = DISTRICT_CITY_ALIASES[key];
    return {
      cityId: cityId || match.cityId,
      state: String(state || match.state).trim(),
      district: match.district,
      geographicScope: "DISTRICT",
      adminLevel: "Admin2"
    };
  }
  return {
    cityId: cityId || null,
    state: String(state || "Karnataka").trim() || "India",
    district: String(district || areaClean || "Unspecified District").trim(),
    geographicScope: "DISTRICT",
    adminLevel: "Admin2"
  };
}

function getIndianSeasonLabel(date = new Date()) {
  const month = new Date(date).getUTCMonth() + 1; // 1-12
  if (month >= 3 && month <= 5) {
    return { id: "SUMMER", label: "Pre-Monsoon / Summer (Mar–May)", summary: "Higher ambient heat and water storage risk" };
  }
  if (month >= 6 && month <= 9) {
    return { id: "MONSOON_SWM", label: "Southwest Monsoon (Jun–Sep)", summary: "Peak rainfall, standing-water vector breeding, and waterborne contamination risk" };
  }
  if (month >= 10 && month <= 11) {
    return { id: "POST_MONSOON", label: "Post-Monsoon / Northeast Monsoon (Oct–Nov)", summary: "Residual humidity, Aedes breeding peaks, and vector-borne/respiratory transition" };
  }
  return { id: "WINTER", label: "Winter / Cool Season (Dec–Feb)", summary: "Cooler mornings/nights and higher upper-respiratory circulation" };
}

module.exports = {
  KARNATAKA_OFFICIAL_DISTRICTS,
  resolveDiseaseSpec,
  inferDiseaseCategory,
  normalizeGeography,
  isNationalIndiaScope,
  resolveKarnatakaDistrict,
  resolveGeographicScopeMeta,
  getIndianSeasonLabel
};
