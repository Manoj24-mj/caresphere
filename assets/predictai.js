(function (root) {
  "use strict";

  const core = root.CareSpherePredictAICore;

  const ADMIN_MODULES = [
    { key: "disease", label: "Disease Predictor", enumKey: "DISEASE" },
    { key: "beds", label: "Bed Availability Predictor", enumKey: "BED" },
    { key: "blood", label: "Blood Demand Predictor", enumKey: "BLOOD" },
    { key: "medicine", label: "Medicine Demand Predictor", enumKey: "MEDICINE" },
    { key: "hospital", label: "Hospital Demand Predictor", enumKey: "HOSPITAL" },
    { key: "staff", label: "Staff Requirement Predictor", enumKey: "STAFF" },
    { key: "monitoring", label: "Data Quality & Model Monitoring", enumKey: "MONITORING" },
    { key: "ingest", label: "Dataset Ingestion & Provenance", enumKey: "INGEST" }
  ];

  const HOSPITAL_MODULES = [
    { key: "overview", label: "Hospital Predictor Overview" },
    { key: "disease", label: "Local Disease Predictor" },
    { key: "beds", label: "Bed Availability Predictor" },
    { key: "blood", label: "Blood Demand Predictor" },
    { key: "medicine", label: "Medicine Demand Predictor" },
    { key: "hospital", label: "Hospital Demand Predictor" },
    { key: "staff", label: "Staff Requirement Predictor" }
  ];

  function createDefaultAssessmentDraft() {
    return {
      wizardStep: 1,
      populationGroup: "",
      ageYears: "",
      ageMonths: "",
      gender: "unspecified",
      severity: "mild",
      durationDays: "",
      feverCelsius: "",
      symptoms: [],
      medicalHistory: [],
      riskFactors: [],
      dangerSigns: []
    };
  }

  const state = {
    patient: {
      loading: false,
      assessing: false,
      loadedKey: "",
      error: "",
      statusMsg: "",
      selectedDependentId: "",
      summary: null,
      outlook: null,
      consents: [],
      dependents: [],
      lastEscalation: null,
      assessmentResult: null,
      assessmentPopulationGroup: "",
      assessmentDraft: createDefaultAssessmentDraft(),
      analyticsTab: "trend",
      analyticsScope: "district",
      analyticsSeriesView: "both",
      analyticsDateRange: "all",
      analyticsDistrict: "ALL",
      analyticsDisease: "ALL",
      analyticsHorizon: "auto",
      showEmergencyGuide: false,
      showDependentForm: false,
      showClinicalForm: false
    },
    doctor: {
      loading: false,
      loadedKey: "",
      error: "",
      statusMsg: "",
      selectedPatientId: "",
      cityFilter: "bengaluru",
      report: null
    },
    hospital: {
      loading: false,
      loadedKey: "",
      error: "",
      activeTab: "overview",
      cityFilter: "bengaluru",
      overviewData: null,
      subModuleData: null
    },
    admin: {
      activeModule: "disease",
      loading: false,
      loadedKey: "",
      error: "",
      statusMsg: "",
      cityFilter: "bengaluru",
      categoryFilter: "",
      moduleData: null,
      monitoringData: null,
      sources: []
    },
    _lastRole: null,
    _lastAuthUserId: null,
    _lastAuthUserRole: null
  };

  function createInitialPatientState() {
    return {
      loading: false,
      assessing: false,
      loadedKey: "",
      error: "",
      statusMsg: "",
      selectedDependentId: "",
      summary: null,
      outlook: null,
      consents: [],
      dependents: [],
      lastEscalation: null,
      assessmentResult: null,
      assessmentPopulationGroup: "",
      assessmentDraft: createDefaultAssessmentDraft(),
      analyticsTab: "trend",
      analyticsScope: "district",
      analyticsSeriesView: "both",
      analyticsDateRange: "all",
      analyticsDistrict: "ALL",
      analyticsDisease: "ALL",
      analyticsHorizon: "auto",
      showEmergencyGuide: false,
      showDependentForm: false,
      showClinicalForm: false
    };
  }

  function createInitialDoctorState() {
    return {
      loading: false,
      loadedKey: "",
      error: "",
      statusMsg: "",
      selectedPatientId: "",
      cityFilter: "bengaluru",
      report: null
    };
  }

  function createInitialHospitalState() {
    return {
      loading: false,
      loadedKey: "",
      error: "",
      activeTab: "overview",
      cityFilter: "bengaluru",
      overviewData: null,
      subModuleData: null
    };
  }

  function createInitialAdminState() {
    return {
      activeModule: "disease",
      loading: false,
      loadedKey: "",
      error: "",
      statusMsg: "",
      cityFilter: "bengaluru",
      categoryFilter: "",
      moduleData: null,
      monitoringData: null,
      sources: []
    };
  }

  function resetSessionState() {
    state.patient = createInitialPatientState();
    state.doctor = createInitialDoctorState();
    state.hospital = createInitialHospitalState();
    state.admin = createInitialAdminState();
    state._lastRole = null;
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("caresphere:auth-change", event => {
      const detail = event?.detail || {};
      const nextUserId = detail.authenticated && detail.user ? detail.user.id : null;
      const nextRole = detail.authenticated && detail.user ? String(detail.user.role || "").toUpperCase() : null;
      if (!detail.authenticated || nextUserId !== state._lastAuthUserId || nextRole !== state._lastAuthUserRole) {
        resetSessionState();
      }
      state._lastAuthUserId = nextUserId;
      state._lastAuthUserRole = nextRole;
    });
  }

  function api() {
    return root.CareSphereAPI || null;
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, ch => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[ch]);
  }

  function renderDataTag(tag) {
    const clean = String(tag || "PUBLIC_DATA").toUpperCase();
    const label = clean.replace(/_/g, " ");
    let cls = "is-public";
    if (clean === "LIVE_DATA" || clean === "RECORDED_CLINICAL_FACT") cls = "is-live";
    else if (clean === "HISTORICAL_DATA") cls = "is-historical";
    else if (clean === "FORECAST") cls = "is-forecast";
    else if (clean === "DEMONSTRATION_DATA" || clean === "DECISION_SUPPORT_ONLY") cls = "is-demo";
    else if (clean.includes("BLOCKED")) cls = "is-blocked";
    return `<span class="predictai-tag ${cls}">${escapeHtml(label)}</span>`;
  }

  function refreshView() {
    const content = document.getElementById("content");
    if (!content) return;
    if (content.querySelector('[data-predictai-view="patient"]')) {
      content.innerHTML = renderPatientWorkspace({ skipFetchIfSame: true });
    } else if (content.querySelector('[data-predictai-view="doctor"]')) {
      content.innerHTML = renderDoctorWorkspace({ skipFetchIfSame: true });
    } else if (content.querySelector('[data-predictai-view="hospital"]')) {
      content.innerHTML = renderHospitalWorkspace({ skipFetchIfSame: true });
    } else if (content.querySelector('[data-predictai-view="admin"]')) {
      content.innerHTML = renderAdminWorkspace(state._lastRole || "admin", { skipFetchIfSame: true });
    }
  }

  // ====================================================================
  // 1. PATIENT VIEW: DISEASE PREDICTOR
  // ====================================================================

  async function loadPatientData(cityId, lang) {
    const client = api();
    if (!client || state.patient.loading) return;
    const reqKey = `${client.getToken() ? "auth" : "anon"}|${state.patient.selectedDependentId}|${cityId}|${lang}`;

    state.patient.loading = true;
    state.patient.error = "";
    refreshView();

    try {
      const user = client.getUser?.();
      const isAuthPatient = Boolean(client.getToken?.() && String(user?.role || "").toUpperCase() === "PATIENT");

      if (isAuthPatient) {
        const [summaryRes, consentRes, depRes] = await Promise.all([
          client.getPredictMySummary({ dependentId: state.patient.selectedDependentId, cityId, lang }),
          client.getPredictConsents(),
          client.listPredictDependents()
        ]);
        if (summaryRes.success) {
          state.patient.summary = summaryRes.data;
          state.patient.outlook = summaryRes.data?.environmentalOutlook || null;
        } else {
          state.patient.error = summaryRes.error || "Unable to load Disease Predictor insights.";
        }
        if (consentRes.success) state.patient.consents = consentRes.data?.consents || [];
        if (depRes.success) state.patient.dependents = depRes.data?.dependents || [];
      } else {
        const outRes = await client.getPredictEnvironmentalOutlook(cityId);
        if (outRes.success) {
          state.patient.outlook = outRes.data;
          state.patient.summary = null;
        } else {
          state.patient.error = outRes.error || "Unable to fetch regional disease outlook.";
        }
      }
      state.patient.loadedKey = reqKey;
    } catch (err) {
      state.patient.error = err.message || "Failed to connect to Disease Predictor service.";
    } finally {
      state.patient.loading = false;
      refreshView();
    }
  }

  function collectUniqueEscalationAlerts(lastEsc, summaryEsc) {
    const merged = [];
    const seen = new Set();
    for (const source of [lastEsc, summaryEsc]) {
      const list = Array.isArray(source?.alerts) ? source.alerts : [];
      for (const item of list) {
        const key = String(item.code || item.title || "").toUpperCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        merged.push(item);
      }
    }
    return merged;
  }

  function renderEscalationBanner(escalation, extraAlerts = null) {
    const alerts = Array.isArray(extraAlerts) ? extraAlerts : (Array.isArray(escalation?.alerts) ? escalation.alerts : []);
    if (alerts.length === 0) return "";
    const guideOpen = Boolean(state.patient.showEmergencyGuide);
    return `
      <section id="predictaiEmergencySection" class="predictai-emergency-wrap predictai-animate-in" aria-label="Emergency Health Alert" role="alert">
        ${alerts.map(a => `
          <div class="predictai-emergency-banner">
            <div class="predictai-rec-head">
              <div class="predictai-badge-row">
                <span class="predictai-tag is-urgent">EMERGENCY ALERT</span>
                <strong>${escapeHtml(a.title || "Urgent Warning Sign Found")}</strong>
              </div>
              <button class="button small predictai-emergency-guide-btn" type="button" data-predictai-action="toggle-emergency-guide" aria-expanded="${guideOpen ? "true" : "false"}">
                ${guideOpen ? "Hide guide" : "What should I do?"}
              </button>
            </div>
            <p style="margin:0;font-size:14px;"><strong>Warning found:</strong> ${escapeHtml(a.triggeredByAnswer || a.summary)}</p>
            <p style="margin:0;"><strong>Why this matters:</strong> ${escapeHtml(a.summary)}</p>
            <div class="predictai-emergency-actions">
              <a class="button emergency small" href="tel:108">📞 Call 108 Ambulance</a>
              <a class="button secondary small" href="tel:112">📞 Call 112 Helpline</a>
            </div>
            ${guideOpen ? `
              <div class="predictai-emergency-steps">
                <strong>What to do right now:</strong>
                <ul>
                  <li>${escapeHtml(a.action || "Go to the nearest emergency hospital immediately.")}</li>
                  <li>Do not wait to see if symptoms improve on their own, and do not give unprescribed medicine doses.</li>
                  <li>If available, carry your CareSphere Health Vault or recent prescriptions to the doctor.</li>
                </ul>
                <small>Based on your answer under ${escapeHtml(a.source || "WHO / CareSphere Clinical Safety Rules")}</small>
              </div>
            ` : ""}
          </div>
        `).join("")}
      </section>
    `;
  }

  function simplifyCareBullet(text) {
    const s = String(text || "");
    if (/hydration|oral rehydration|fluid|ors|water/i.test(s)) return `💧 ${s}`;
    if (/hand|hygiene|soap|wash/i.test(s)) return `🧼 ${s}`;
    if (/mosquito|bite|net|stagnant/i.test(s)) return `🦟 ${s}`;
    if (/rest|sleep|mask|crowd/i.test(s)) return `🛏️ ${s}`;
    if (/doctor|clinician|paediatric|hospital|108/i.test(s)) return `🩺 ${s}`;
    return `✅ ${s}`;
  }

  function renderRecommendationCard(card, idx = 0) {
    const priorityCls = card.priority === "HIGH" ? "is-urgent" : (card.priority === "MEDIUM" ? "is-demo" : "is-live");
    const priorityLabel = card.priority === "HIGH" ? "Important" : (card.priority === "MEDIUM" ? "Helpful Tip" : "Daily Habit");
    return `
      <details class="predictai-accordion predictai-animate-in" ${idx === 0 ? "open" : ""}>
        <summary class="predictai-accordion-summary">
          <div class="predictai-accordion-title">
            <strong>${escapeHtml(card.concern)}</strong>
            <span class="predictai-muted">${escapeHtml(card.whyRelevantToYou)}</span>
          </div>
          <div class="predictai-badge-row">
            <span class="predictai-tag ${priorityCls}">${priorityLabel}</span>
            <span class="predictai-chevron" aria-hidden="true">▾</span>
          </div>
        </summary>
        <div class="predictai-accordion-body">
          <div class="predictai-rec-grid">
            <div class="predictai-rec-box">
              <strong>Simple Things You Can Do</strong>
              <ul>${(card.precautions || []).map(x => `<li>${escapeHtml(simplifyCareBullet(x))}</li>`).join("")}</ul>
            </div>
            <div class="predictai-rec-box">
              <strong>When to See a Doctor</strong>
              <ul>${(card.warningSigns || []).map(x => `<li>⚠️ ${escapeHtml(x)}</li>`).join("")}</ul>
              <p style="margin:6px 0 0;"><strong>Next step:</strong> ${escapeHtml(card.whenToContactDoctor)}</p>
            </div>
          </div>
          ${((card.personalFactorsConsidered || []).length || (card.seasonalGeoFactors || []).length) ? `
            <details class="predictai-subaccordion">
              <summary>Why is this shown to me?</summary>
              <div class="predictai-rec-grid" style="margin-top:8px;">
                <div class="predictai-rec-box">
                  <strong>Personal Details Used</strong>
                  <ul>${(card.personalFactorsConsidered || []).map(x => `<li>${escapeHtml(x)}</li>`).join("")}</ul>
                </div>
                <div class="predictai-rec-box">
                  <strong>Local Weather &amp; Season</strong>
                  <ul>${(card.seasonalGeoFactors || []).map(x => `<li>${escapeHtml(x)}</li>`).join("")}</ul>
                </div>
              </div>
            </details>
          ` : ""}
        </div>
      </details>
    `;
  }

  function renderPaediatricSection(summary) {
    if (!summary || summary.profileType !== "PAEDIATRIC_DEPENDENT") return "";
    const imm = summary.immunization || {};
    const gr = summary.growthEvaluation || {};
    const subj = summary.subject || {};

    return `
      <section class="predictai-panel" aria-label="Paediatric Health Intelligence">
        <div class="predictai-rec-head">
          <div>
            <h2>Paediatric Health Intelligence — ${escapeHtml(subj.displayName || "Child")}</h2>
            <p class="predictai-muted">${escapeHtml(subj.ageGroup?.label || "Child profile")} · ${escapeHtml(subj.city || "")}${subj.birthWeightGrams ? ` · Birth wt: ${escapeHtml(subj.birthWeightGrams)}g` : ""}${subj.allergies ? ` · Allergies: ${escapeHtml(subj.allergies)}` : ""}${subj.chronicConditions ? ` · Conditions: ${escapeHtml(subj.chronicConditions)}` : ""}${subj.neonatalNotes ? ` · Neonatal/Illness notes: ${escapeHtml(subj.neonatalNotes)}` : ""}</p>
          </div>
          <span class="predictai-tag is-public">DPDP §9 Guardian Verified</span>
        </div>
        ${summary.urgentEscalations?.prematurityNote ? `<div class="predictai-state is-warning">${escapeHtml(summary.urgentEscalations.prematurityNote)}</div>` : ""}
        <div class="predictai-section-grid">
          <div class="predictai-rec-box">
            <strong>UIP Immunization Schedule (${escapeHtml(imm.scheduleVersion || "MoHFW UIP")})</strong>
            ${imm.missingHistoryNotice ? `<p class="predictai-muted">${escapeHtml(imm.missingHistoryNotice)}</p>` : ""}
            <p style="margin:6px 0;"><strong>Due / Verify Now:</strong> ${imm.dueNow?.length ? imm.dueNow.map(d => escapeHtml(d.label)).join(", ") : "None flagged in current window"}</p>
            <p style="margin:6px 0;"><strong>Upcoming Soon:</strong> ${imm.upcomingSoon?.length ? imm.upcomingSoon.map(d => `${escapeHtml(d.label)} (${escapeHtml(d.targetAgeLabel)})`).join(", ") : "None in next 60 days"}</p>
            <p style="margin:6px 0;"><strong>Documented Completed:</strong> ${imm.completed?.length ? imm.completed.map(d => escapeHtml(d.label)).join(", ") : "0 recorded"}</p>
            ${summary.developmentalMilestones ? `<hr style="border:none;border-top:1px solid var(--cs-border,#E2E8F0);margin:8px 0;"><strong>Developmental Milestones (${escapeHtml(summary.developmentalMilestones.label)})</strong><ul>${(summary.developmentalMilestones.keyChecks || []).map(m => `<li>${escapeHtml(m)}</li>`).join("")}</ul>` : ""}
          </div>
          <div class="predictai-rec-box">
            <strong>WHO Child Growth Tracking (0–60 Months LMS)</strong>
            ${gr.evaluable
              ? `<p style="margin:6px 0;">
                   ${gr.results?.weightForAge ? `Weight-for-age: <strong>${gr.results.weightForAge.valueKg} kg</strong> (Z: ${gr.results.weightForAge.zScore}, ${gr.results.weightForAge.percentile}th %ile, ${escapeHtml(gr.results.weightForAge.classification)})<br>` : ""}
                   ${gr.results?.lengthHeightForAge ? `Length/Height-for-age: <strong>${gr.results.lengthHeightForAge.valueCm} cm</strong> (Z: ${gr.results.lengthHeightForAge.zScore}, ${gr.results.lengthHeightForAge.percentile}th %ile, ${escapeHtml(gr.results.lengthHeightForAge.classification)})` : ""}
                 </p>
                 <p class="predictai-muted">${gr.usedCorrectedAge ? "Corrected preterm age applied for growth only (immunizations remain chronological)." : ""}</p>`
              : `<p class="predictai-muted">${escapeHtml(gr.message || "No growth measurements recorded yet.")}</p>`}
            <form class="predictai-form-grid" data-predictai-form="growth" style="margin-top:8px;">
              <label>Weight (kg)<input name="weightKg" type="number" step="0.01" min="0.5" max="75" placeholder="e.g. 7.4"></label>
              <label>Height/Length (cm)<input name="heightCm" type="number" step="0.1" min="25" max="155" placeholder="e.g. 67.5"></label>
              <button class="button small" type="submit">Log Child Measurement</button>
            </form>
          </div>
        </div>
        <p class="predictai-muted">${escapeHtml(summary.urgentEscalations?.dosePolicyNote || "")}</p>
      </section>
    `;
  }

  function getPlainRiskMeta(category) {
    const clean = String(category || "LOW").toUpperCase();
    if (clean === "URGENT_EMERGENCY" || clean === "URGENT") {
      return {
        label: "Urgent Medical Attention",
        icon: "🚨",
        css: "is-urgent",
        stroke: "#DC2626",
        pct: 96,
        explanation: "Seek emergency medical care immediately."
      };
    }
    if (clean === "ELEVATED" || clean === "HIGH") {
      return {
        label: "High Risk",
        icon: "⚠️",
        css: "is-high",
        stroke: "#EA580C",
        pct: 76,
        explanation: "Your symptoms may need medical attention. Please contact a healthcare professional."
      };
    }
    if (clean === "MODERATE") {
      return {
        label: "Moderate Risk",
        icon: "🩺",
        css: "is-moderate",
        stroke: "#D97706",
        pct: 48,
        explanation: "Some symptoms need attention. Follow the health advice below."
      };
    }
    return {
      label: "Low Risk",
      icon: "✅",
      css: "is-low",
      stroke: "#0D9488",
      pct: 22,
      explanation: "No serious warning signs were found in this assessment."
    };
  }

  function renderDiseaseAssessmentResults(assessment) {
    if (!assessment) return "";
    const risks = assessment.possibleDiseaseRisks || [];
    const pop = assessment.populationGroup || {};
    const rm = getPlainRiskMeta(assessment.overallRiskCategory);
    const radius = 38;
    const circum = 2 * Math.PI * radius;
    const offset = circum * (1 - rm.pct / 100);

    return `
      <section class="predictai-panel predictai-assessment-results predictai-animate-in ${rm.css}" aria-label="Disease Predictor Risk Summary">
        <div class="predictai-risk-hero">
          <div class="predictai-gauge-box" role="img" aria-label="Health Check Status: ${escapeHtml(rm.label)}">
            <svg class="predictai-gauge-svg" viewBox="0 0 100 100" aria-hidden="true">
              <circle class="predictai-gauge-bg" cx="50" cy="50" r="${radius}" />
              <circle class="predictai-gauge-fill ${rm.css}" cx="50" cy="50" r="${radius}" stroke="${rm.stroke}" stroke-dasharray="${circum.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}" />
            </svg>
            <div class="predictai-gauge-center">
              <span class="predictai-gauge-icon" aria-hidden="true">${rm.icon}</span>
            </div>
          </div>

          <div class="predictai-risk-hero-copy">
            <div class="predictai-badge-row">
              <span class="predictai-tag ${rm.css}">${escapeHtml(rm.icon)} ${escapeHtml(rm.label)}</span>
              <span class="predictai-tag is-public">${escapeHtml(pop.label || "General")} (${escapeHtml(pop.ageText || "Age flexible")})</span>
            </div>
            <h3>Your Health Check Result: ${escapeHtml(rm.label)}</h3>
            <p class="predictai-risk-plain">${escapeHtml(rm.explanation)}</p>
            <div class="predictai-heartbeat-row" aria-hidden="true">
              <svg class="predictai-heartbeat-svg" viewBox="0 0 160 28">
                <polyline class="predictai-heartbeat-line" fill="none" stroke="${rm.stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="2,14 28,14 36,6 44,23 52,3 60,21 67,14 96,14 103,8 110,20 117,14 158,14" />
              </svg>
              <small class="predictai-muted">Decorative health visual · Does not measure real heart rate</small>
            </div>
            ${assessment.ageBracketAdjustedNote ? `<div class="predictai-state is-warning" style="margin-top:6px;">${escapeHtml(assessment.ageBracketAdjustedNote)}</div>` : ""}
          </div>
        </div>

        ${risks.length ? `
          <div class="predictai-section-grid" style="margin-top:12px;">
            ${risks.map((risk, idx) => {
              const cardMeta = getPlainRiskMeta(risk.riskCategory);
              return `
                <article class="predictai-rec-card predictai-animate-in" style="animation-delay:${Math.min(idx * 60, 240)}ms;">
                  <div class="predictai-rec-head">
                    <strong>${escapeHtml(risk.name)}</strong>
                    <span class="predictai-tag ${cardMeta.css}">${escapeHtml(cardMeta.icon)} ${escapeHtml(cardMeta.label)}</span>
                  </div>
                  <p style="margin:0;font-size:13.5px;color:var(--cs-midnight,#101B35);">${escapeHtml(risk.summary)}</p>
                  <p class="predictai-muted" style="margin:0;"><strong>When to see a doctor:</strong> ${escapeHtml(risk.whenToConsultDoctor)}</p>

                  <details class="predictai-subaccordion">
                    <summary>Why did I get this result?</summary>
                    <div class="predictai-rec-box" style="margin-top:8px;">
                      <ul>
                        ${(risk.contributingSymptoms || []).map(s => `<li>Symptom you picked: ${escapeHtml(s)}</li>`).join("")}
                        ${(risk.contributingRiskFactors || []).map(f => `<li>Health or lifestyle factor: ${escapeHtml(f)}</li>`).join("")}
                        ${(risk.regionalSeasonalSignals || []).map(r => `<li>Local weather &amp; area context: ${escapeHtml(r)}</li>`).join("")}
                      </ul>
                    </div>
                  </details>

                  <details class="predictai-subaccordion">
                    <summary>How can I stay safe?</summary>
                    <div class="predictai-rec-box" style="margin-top:8px;">
                      <strong>Steps you can take:</strong>
                      <ul>${(risk.recommendedPrecautions || []).map(p => `<li>${escapeHtml(simplifyCareBullet(p))}</li>`).join("")}</ul>
                      <strong style="margin-top:6px;">Get urgent help immediately if you notice:</strong>
                      <ul>${(risk.emergencyWarningSigns || []).map(w => `<li>🚨 ${escapeHtml(w)}</li>`).join("")}</ul>
                    </div>
                  </details>
                </article>
              `;
            }).join("")}
          </div>
        ` : ""}
      </section>
    `;
  }

  function renderPatientOverviewCards({ summary, outlook, trends, isAuthPatient, vaultConsentChecked }) {
    const assessment = state.patient.assessmentResult;
    const rm = assessment ? getPlainRiskMeta(assessment.overallRiskCategory) : null;
    const riskCount = assessment ? (assessment.possibleDiseaseRisks?.length || 0) : 0;

    const matchingDistrictTrends = trends.length
      ? trends
      : (outlook?.regionalDiseases || []);
    const primaryTrend = matchingDistrictTrends[0] || null;
    const cityName = outlook?.city?.name || "Bengaluru";

    const histClimate = outlook?.weatherSummary?.historicalClimateContext;
    const seasonId = String(outlook?.season?.id || "").toLowerCase();
    const seasonTip = seasonId.includes("winter")
      ? "Cool season is here. Stay warm and drink enough water."
      : seasonId.includes("summer")
        ? "Warm season is here. Drink clean water often and avoid hot midday sun."
        : "Rainy/mosquito season is active. Keep water covered and avoid mosquito bites.";
    const recCount = summary?.recommendations?.length || 0;

    return `
      <div class="predictai-overview-grid" aria-label="AI Disease Intelligence Overview">
        <article class="predictai-kpi-card predictai-animate-in ${rm ? rm.css : ""}">
          <div class="predictai-kpi-top">
            <span class="predictai-kpi-icon" aria-hidden="true">${rm ? rm.icon : "🩺"}</span>
            <span class="predictai-tag ${rm ? rm.css : "is-public"}">${escapeHtml(rm ? rm.label : "Not Checked Yet")}</span>
          </div>
          <h4>Your Health Check</h4>
          <strong>${escapeHtml(assessment ? (riskCount > 0 && assessment.overallRiskCategory !== "LOW" ? `${riskCount} ${riskCount === 1 ? "thing needs" : "things need"} attention.` : rm.explanation) : (isAuthPatient ? "Start the 7-step check below" : "Sign in to check your health"))}</strong>
          <small>${isAuthPatient ? (vaultConsentChecked ? "Using your approved health info privately" : "Approved health vault sharing is off") : "Public regional data shown above"}</small>
        </article>

        <article class="predictai-kpi-card predictai-animate-in">
          <div class="predictai-kpi-top">
            <span class="predictai-kpi-icon" aria-hidden="true">📍</span>
            ${renderDataTag(primaryTrend?.dataTag || "PUBLIC_DATA")}
          </div>
          <h4>Diseases in Your Area</h4>
          <strong>${escapeHtml(`Disease records available for ${cityName}.`)}</strong>
          <small>${primaryTrend ? `Past record date: ${escapeHtml(primaryTrend.latestPeriod)} (not live today)` : "Regional records will show once uploaded"}</small>
        </article>

        <article class="predictai-kpi-card predictai-animate-in">
          <div class="predictai-kpi-top">
            <span class="predictai-kpi-icon" aria-hidden="true">🌦️</span>
            <span class="predictai-tag is-forecast">SEASON UPDATE</span>
          </div>
          <h4>Seasonal Health Update</h4>
          <strong>${escapeHtml(outlook?.season?.label || "Seasonal Outlook")}</strong>
          <small>${histClimate ? `${seasonTip} (Avg ${escapeHtml(histClimate.meanTempC ?? "N/A")}°C · Humidity ${escapeHtml(histClimate.meanHumidityPct ?? "N/A")}%)` : seasonTip}</small>
        </article>

        <article class="predictai-kpi-card predictai-animate-in">
          <div class="predictai-kpi-top">
            <span class="predictai-kpi-icon" aria-hidden="true">🛡️</span>
            <span class="predictai-tag is-live">${recCount > 0 ? `${recCount} READY` : "ACTIVE"}</span>
          </div>
          <h4>Your Prevention Plan</h4>
          <strong>${recCount > 0 ? "Your health tips are ready." : (isAuthPatient ? "Loading your personal tips" : "General seasonal safety tips")}</strong>
          <small>${summary?.urgentEscalations?.hasImmediateEmergency ? "Urgent warning active — check alert below!" : "Simple daily habits to help you stay safe"}</small>
        </article>
      </div>
    `;
  }

  function renderGuidedAssessmentWizard() {
    const d = state.patient.assessmentDraft || createDefaultAssessmentDraft();
    const step = Math.min(7, Math.max(1, Number(d.wizardStep) || 1));
    const stepTitles = [
      "Who are you checking for?",
      "How old is the person?",
      "What health problems are they having?",
      "How long have they been feeling unwell?",
      "Does the person have a fever?",
      "Does the person have any existing health conditions?",
      "Review your answers"
    ];
    const progressPct = Math.round((step / 7) * 100);
    const hasSymptom = code => (d.symptoms || []).includes(code);
    const hasCond = code => (d.medicalHistory || []).includes(code);
    const hasRisk = code => (d.riskFactors || []).includes(code);
    const hasDanger = code => (d.dangerSigns || []).includes(code);

    const parsedAgeMonths = d.ageMonths !== "" && Number.isFinite(Number(d.ageMonths)) ? Number(d.ageMonths) : null;
    const monthsOver24Warning = d.populationGroup === "infant" && parsedAgeMonths !== null && parsedAgeMonths > 24;

    const chipBox = (name, value, label, checked) =>
      `<label class="predictai-pill-chip ${checked ? "is-checked" : ""}"><input type="checkbox" name="${name}" value="${escapeHtml(value)}" ${checked ? "checked" : ""}><span>${escapeHtml(label)}</span></label>`;

    return `
      <section class="predictai-panel predictai-animate-in" aria-label="Guided 7-Step Disease Assessment">
        <div class="predictai-rec-head">
          <div>
            <h3>Guided Health Risk Check</h3>
            <p class="predictai-muted">Step ${step} of 7 · <strong>${escapeHtml(stepTitles[step - 1])}</strong></p>
          </div>
          <span class="predictai-tag is-public">Easy 7-Step Check</span>
        </div>

        <div class="predictai-stepper-bar" role="progressbar" aria-valuemin="1" aria-valuemax="7" aria-valuenow="${step}" aria-label="Assessment progress">
          <div class="predictai-stepper-fill" style="width:${progressPct}%;"></div>
        </div>
        <div class="predictai-step-pills" role="tablist" aria-label="Assessment Steps">
          ${["1. Person", "2. Age", "3. Symptoms", "4. Days", "5. Fever", "6. History", "7. Check"].map((lbl, idx) => `<button type="button" class="predictai-step-pill ${step === idx + 1 ? "is-active" : (idx + 1 < step ? "is-complete" : "")}" data-predictai-action="goto-assessment-step" data-step="${idx + 1}">${lbl}</button>`).join("")}
        </div>

        <form class="predictai-form" data-predictai-form="disease-assessment" novalidate>
          <fieldset class="predictai-wizard-pane" data-step-pane="1" ${step === 1 ? "" : "hidden"}>
            <legend class="predictai-fieldset-label">Question 1: Who are you checking for?</legend>
            <div class="predictai-pop-grid">
              ${[
                ["infant", "👶", "Baby / Infant", "0 to 24 months (under 2 years)"],
                ["child", "🧒", "Child / Teenager", "25 months to 17 years"],
                ["adult", "🧑", "Adult", "18 to 59 years"],
                ["elderly", "🧓", "Older Adult / Senior", "60 years or older"]
              ].map(([val, icon, title, sub]) => `
                <button type="button" class="predictai-pop-card ${d.populationGroup === val ? "is-selected" : ""}" data-predictai-action="pick-pop-group" data-pop-value="${val}">
                  <span class="predictai-pop-icon" aria-hidden="true">${icon}</span>
                  <strong>${escapeHtml(title)}</strong>
                  <small>${escapeHtml(sub)}</small>
                </button>
              `).join("")}
            </div>
            <label style="margin-top:8px;">Or pick from list:
              <select name="populationGroup" data-predictai-action="assessment-pop-group">
                <option value="" ${!d.populationGroup ? "selected" : ""}>Use my active profile age automatically</option>
                <option value="infant" ${d.populationGroup === "infant" ? "selected" : ""}>Baby / Infant (0–24 months)</option>
                <option value="child" ${d.populationGroup === "child" ? "selected" : ""}>Child / Teenager (25 months–17 years)</option>
                <option value="adult" ${d.populationGroup === "adult" ? "selected" : ""}>Adult (18–59 years)</option>
                <option value="elderly" ${d.populationGroup === "elderly" ? "selected" : ""}>Older Adult (60+ years)</option>
              </select>
            </label>
          </fieldset>

          <fieldset class="predictai-wizard-pane" data-step-pane="2" ${step === 2 ? "" : "hidden"}>
            <legend class="predictai-fieldset-label">Question 2: How old is the person?</legend>
            <div class="predictai-form-grid">
              ${d.populationGroup === "infant"
                ? `<label>Baby Age in Months (0 to 24 months for infants; up to 216 supported)<input name="ageMonths" type="number" min="0" max="216" step="1" placeholder="e.g. 6" value="${escapeHtml(d.ageMonths)}"></label>`
                : `<label>Age in Years (0 to 120 years, optional)<input name="ageYears" type="number" min="0" max="120" step="1" placeholder="e.g. 34" value="${escapeHtml(d.ageYears)}"></label>`}
              <label>Gender (only if helpful for health tips)
                <select name="gender">
                  <option value="unspecified" ${d.gender === "unspecified" ? "selected" : ""}>Prefer not to say</option>
                  <option value="female" ${d.gender === "female" ? "selected" : ""}>Female</option>
                  <option value="male" ${d.gender === "male" ? "selected" : ""}>Male</option>
                  <option value="other" ${d.gender === "other" ? "selected" : ""}>Other</option>
                </select>
              </label>
            </div>
            ${monthsOver24Warning ? `<div class="predictai-state is-warning" style="margin-top:8px;">Note: ${parsedAgeMonths} months is over 24 months, so PredictAI will check this person as a <strong>Child (2–17 years)</strong> rather than an infant.</div>` : ""}
          </fieldset>

          <fieldset class="predictai-wizard-pane" data-step-pane="3" ${step === 3 ? "" : "hidden"}>
            <legend class="predictai-fieldset-label">Question 3: What health problems are they having? (Leave blank if feeling healthy today)</legend>
            <div class="predictai-assessment-fieldset">
              <strong class="predictai-fieldset-label">Fever &amp; Body Pain</strong>
              <div class="predictai-badge-row">
                ${chipBox("symptom", "FEVER", "🤒 Fever", hasSymptom("FEVER"))}
                ${chipBox("symptom", "CHILLS", "🥶 Chills / Shivering", hasSymptom("CHILLS"))}
                ${chipBox("symptom", "BODY_ACHE_JOINT", "🦴 Body / Joint Pain", hasSymptom("BODY_ACHE_JOINT"))}
                ${chipBox("symptom", "RETRO_ORBITAL_HEADACHE", "🤕 Headache / Eye Pain", hasSymptom("RETRO_ORBITAL_HEADACHE"))}
                ${chipBox("symptom", "RASH", "🩹 Skin Rash", hasSymptom("RASH"))}
              </div>
              <strong class="predictai-fieldset-label" style="margin-top:6px;">Breathing, Cough &amp; Throat</strong>
              <div class="predictai-badge-row">
                ${chipBox("symptom", "COUGH_COLD", "🤧 Cough / Cold", hasSymptom("COUGH_COLD"))}
                ${chipBox("symptom", "SORE_THROAT", "🗣️ Sore Throat", hasSymptom("SORE_THROAT"))}
                ${chipBox("symptom", "WHEEZE_BREATHLESSNESS", "😮‍💨 Trouble Breathing / Wheeze", hasSymptom("WHEEZE_BREATHLESSNESS"))}
              </div>
              <strong class="predictai-fieldset-label" style="margin-top:6px;">Stomach, Urine &amp; Weakness</strong>
              <div class="predictai-badge-row">
                ${chipBox("symptom", "VOMITING_DIARRHOEA", "🤢 Vomiting / Loose Motions", hasSymptom("VOMITING_DIARRHOEA"))}
                ${chipBox("symptom", "ABDOMINAL_PAIN", "😣 Stomach Pain", hasSymptom("ABDOMINAL_PAIN"))}
                ${chipBox("symptom", "BURNING_URINATION", "🔥 Burning When Passing Urine", hasSymptom("BURNING_URINATION"))}
                ${chipBox("symptom", "FATIGUE_WEAKNESS", "😴 Weakness / Dizziness", hasSymptom("FATIGUE_WEAKNESS"))}
              </div>
            </div>
          </fieldset>

          <fieldset class="predictai-wizard-pane" data-step-pane="4" ${step === 4 ? "" : "hidden"}>
            <legend class="predictai-fieldset-label">Question 4: How long have they been feeling unwell?</legend>
            <div class="predictai-form-grid">
              <label>Number of Days (0–365, optional)<input name="durationDays" type="number" min="0" max="365" placeholder="e.g. 2" value="${escapeHtml(d.durationDays)}"></label>
              <label>How strong are the symptoms?
                <select name="severity">
                  <option value="mild" ${d.severity === "mild" ? "selected" : ""}>Mild — able to drink water and rest</option>
                  <option value="moderate" ${d.severity === "moderate" ? "selected" : ""}>Moderate — hard to do normal daily work</option>
                  <option value="severe" ${d.severity === "severe" ? "selected" : ""}>Severe — very unwell or strong pain</option>
                </select>
              </label>
            </div>
          </fieldset>

          <fieldset class="predictai-wizard-pane" data-step-pane="5" ${step === 5 ? "" : "hidden"}>
            <legend class="predictai-fieldset-label">Question 5: Does the person have a fever or any urgent danger sign?</legend>
            <div class="predictai-form-grid">
              <label>Body Temperature (°C, normal ~37°C, fever 38°C+)<input name="feverCelsius" type="number" step="0.1" min="30" max="45" placeholder="e.g. 38.2" value="${escapeHtml(d.feverCelsius)}"></label>
            </div>
            <div class="predictai-assessment-fieldset">
              <strong class="predictai-fieldset-label">🚨 Serious Warning Signs — Tick ONLY if happening right now:</strong>
              <div class="predictai-badge-row">
                ${chipBox("dangerSign", "UNABLE_TO_DRINK_OR_BREASTFEED", "Unable to drink, suck, or breastfeed", hasDanger("UNABLE_TO_DRINK_OR_BREASTFEED"))}
                ${chipBox("dangerSign", "VOMITS_EVERYTHING", "Vomiting everything eaten or drunk", hasDanger("VOMITS_EVERYTHING"))}
                ${chipBox("dangerSign", "LETHARGIC_OR_UNCONSCIOUS", "Very sleepy, hard to wake up, or unconscious", hasDanger("LETHARGIC_OR_UNCONSCIOUS"))}
                ${chipBox("dangerSign", "FAST_BREATHING_OR_CHEST_INDRAWING", "Very fast breathing or chest pulling in", hasDanger("FAST_BREATHING_OR_CHEST_INDRAWING"))}
                ${chipBox("dangerSign", "CHEST_PAIN_OR_PRESSURE", "Chest pain or severe trouble breathing", hasDanger("CHEST_PAIN_OR_PRESSURE"))}
              </div>
            </div>
          </fieldset>

          <fieldset class="predictai-wizard-pane" data-step-pane="6" ${step === 6 ? "" : "hidden"}>
            <legend class="predictai-fieldset-label">Question 6: Does the person have any existing health conditions or daily risks?</legend>
            <div class="predictai-assessment-fieldset">
              <strong class="predictai-fieldset-label">Existing Health Conditions (if any)</strong>
              <div class="predictai-badge-row">
                ${chipBox("medicalHistory", "DIABETES", "Diabetes (High Sugar)", hasCond("DIABETES"))}
                ${chipBox("medicalHistory", "HYPERTENSION_HEART", "High BP / Heart Problem", hasCond("HYPERTENSION_HEART"))}
                ${chipBox("medicalHistory", "ASTHMA_COPD", "Asthma / Breathing Problem", hasCond("ASTHMA_COPD"))}
                ${chipBox("medicalHistory", "KIDNEY_DISEASE", "Kidney Problem", hasCond("KIDNEY_DISEASE"))}
                ${chipBox("medicalHistory", "PRIOR_CANCER_HISTORY", "Past Cancer History", hasCond("PRIOR_CANCER_HISTORY"))}
                ${chipBox("medicalHistory", "ACTIVE_IMMUNOSUPPRESSION", "Ongoing Cancer / Immunity Treatment", hasCond("ACTIVE_IMMUNOSUPPRESSION"))}
                ${chipBox("medicalHistory", "PREGNANCY", "Currently Pregnant", hasCond("PREGNANCY"))}
              </div>
              <strong class="predictai-fieldset-label" style="margin-top:6px;">Home &amp; Area Risks</strong>
              <div class="predictai-badge-row">
                ${chipBox("riskFactor", "MOSQUITO_EXPOSURE", "🦟 Many Mosquitoes Nearby", hasRisk("MOSQUITO_EXPOSURE"))}
                ${chipBox("riskFactor", "UNSAFE_WATER_FOOD", "🚰 Unfiltered Water / Outside Food", hasRisk("UNSAFE_WATER_FOOD"))}
                ${chipBox("riskFactor", "OUTBREAK_CONTACT", "🤝 Near Someone Who Is Sick", hasRisk("OUTBREAK_CONTACT"))}
                ${chipBox("riskFactor", "HEAT_EXPOSURE", "☀️ Long Time in Hot Sun", hasRisk("HEAT_EXPOSURE"))}
                ${chipBox("riskFactor", "INDOOR_SMOKE_DUST", "💨 Dust, Dampness or Smoke", hasRisk("INDOOR_SMOKE_DUST"))}
                ${chipBox("riskFactor", "INCOMPLETE_IMMUNIZATION", "💉 Missed Vaccines", hasRisk("INCOMPLETE_IMMUNIZATION"))}
              </div>
            </div>
          </fieldset>

          <fieldset class="predictai-wizard-pane" data-step-pane="7" ${step === 7 ? "" : "hidden"}>
            <legend class="predictai-fieldset-label">Step 7: Review your answers before checking</legend>
            <div class="predictai-rec-grid">
              <div class="predictai-rec-box">
                <strong>Person &amp; Age</strong>
                <p style="margin:0;">Group: <strong>${escapeHtml(monthsOver24Warning ? "child (adjusted from >24m)" : (d.populationGroup || "Auto from profile"))}</strong> · Age: <strong>${escapeHtml(d.populationGroup === "infant" ? `${d.ageMonths || "Profile"} months` : `${d.ageYears || "Profile"} years`)}</strong></p>
              </div>
              <div class="predictai-rec-box">
                <strong>Symptoms &amp; Fever</strong>
                <p style="margin:0;">${d.symptoms.length ? escapeHtml(d.symptoms.join(", ")) : "No active symptoms (Healthy preventive check)"} · ${escapeHtml(d.severity)}${d.durationDays ? ` · ${escapeHtml(d.durationDays)} days` : ""}${d.feverCelsius ? ` · ${escapeHtml(d.feverCelsius)}°C` : ""}</p>
              </div>
              <div class="predictai-rec-box">
                <strong>Health History &amp; Warnings</strong>
                <p style="margin:0;">Conditions: ${d.medicalHistory.length ? escapeHtml(d.medicalHistory.join(", ")) : "None"} · Warning signs: ${d.dangerSigns.length ? escapeHtml(d.dangerSigns.join(", ")) : "None"}</p>
              </div>
            </div>
          </fieldset>

          ${state.patient.assessing ? `<div class="predictai-state predictai-animate-in" role="status"><strong>PredictAI is checking your answers...</strong> Preparing plain, personalised guidance.</div>` : ""}

          <div class="predictai-wizard-nav">
            <div>
              ${step > 1 ? `<button class="button ghost small" type="button" data-predictai-action="assessment-prev">← Back</button>` : ""}
              <button class="button ghost small" type="submit" ${state.patient.assessing ? "disabled" : ""}>Asymptomatic / Quick Submit</button>
            </div>
            <div>
              ${step < 7
                ? `<button class="button small" type="button" data-predictai-action="assessment-next">Next Question →</button>`
                : `<button class="button small" type="submit" ${state.patient.assessing ? "disabled" : ""}>Run Disease Predictor Assessment</button>`}
            </div>
          </div>
        </form>
      </section>
    `;
  }

  function filterPatientDiseaseSeries(outlook, regionalTrends) {
    const nationalList = state.patient.summary?.nationalDiseaseTrends || outlook?.nationalDiseaseTrends || [];
    const regionalList = (regionalTrends && regionalTrends.length)
      ? regionalTrends
      : (outlook?.regionalDiseaseTrends || []);
    const activeScope = state.patient.analyticsScope === "national" && nationalList.length > 0 ? "national" : "district";
    const allTrends = activeScope === "national" ? nationalList : regionalList;

    const districts = Array.from(new Set(allTrends.map(t => t.district).filter(Boolean)));
    const diseases = Array.from(new Set(allTrends.map(t => t.diseaseName).filter(Boolean)));
    const selectedDistrict = state.patient.analyticsDistrict !== "ALL" && districts.includes(state.patient.analyticsDistrict)
      ? state.patient.analyticsDistrict
      : "ALL";
    const selectedDisease = state.patient.analyticsDisease !== "ALL" && diseases.includes(state.patient.analyticsDisease)
      ? state.patient.analyticsDisease
      : "ALL";
    const filtered = allTrends.filter(t =>
      (selectedDistrict === "ALL" || t.district === selectedDistrict) &&
      (selectedDisease === "ALL" || t.diseaseName === selectedDisease)
    );
    const sliceHist = hist => (state.patient.analyticsDateRange === "recent3" ? (hist || []).slice(-3) : (hist || []));
    const primary = filtered[0] || allTrends[0] || null;

    const horizons = primary?.futurePrediction?.supportedHorizons || [];
    const requestedHKey = state.patient.analyticsHorizon && state.patient.analyticsHorizon !== "auto"
      ? state.patient.analyticsHorizon
      : primary?.futurePrediction?.defaultHorizonKey;
    const selectedHorizonObj = horizons.find(h => h.key === requestedHKey && h.supported)
      || horizons.find(h => h.key === primary?.futurePrediction?.defaultHorizonKey && h.supported)
      || horizons.find(h => h.supported)
      || null;
    const activeHorizonKey = selectedHorizonObj?.key || primary?.futurePrediction?.defaultHorizonKey || "2y";
    const activeForecastPoints = selectedHorizonObj?.forecastPoints?.length
      ? selectedHorizonObj.forecastPoints
      : (primary?.forecastPoints || []);

    return {
      allTrends,
      hasNationalTrends: nationalList.length > 0,
      activeScope,
      districts,
      diseases,
      selectedDistrict,
      selectedDisease,
      filtered,
      sliceHist,
      primary,
      horizons,
      selectedHorizonObj,
      activeHorizonKey,
      activeForecastPoints
    };
  }

  function getPopulationRiskTierMeta(riskLevel) {
    const lvl = String(riskLevel || "UNKNOWN").toUpperCase();
    if (lvl === "VERY_HIGH") {
      return {
        key: "very-high",
        label: "Very High",
        pct: 92,
        css: "is-urgent",
        stroke: "#DC2626",
        plain: "Recorded or estimated cases are much higher than usual for this area. Follow public health steps closely."
      };
    }
    if (lvl === "HIGH") {
      return {
        key: "high",
        label: "High",
        pct: 74,
        css: "is-high",
        stroke: "#EA580C",
        plain: "Cases are elevated or rising noticeably compared with recent periods."
      };
    }
    if (lvl === "MODERATE") {
      return {
        key: "moderate",
        label: "Moderate",
        pct: 48,
        css: "is-moderate",
        stroke: "#D97706",
        plain: "Moderate disease activity seen in public records. Keep standard daily precautions."
      };
    }
    if (lvl === "LOW") {
      return {
        key: "low",
        label: "Low",
        pct: 22,
        css: "is-low",
        stroke: "#0D9488",
        plain: "Reported case levels are low or stable compared with past patterns."
      };
    }
    return {
      key: "unknown",
      label: "Data Limited",
      pct: 15,
      css: "is-public",
      stroke: "#64748B",
      plain: "Not enough recent disease counts yet to score current activity."
    };
  }

  function formatPlainTrendDirection(dir) {
    const d = String(dir || "").toLowerCase();
    if (d === "increasing") return "Rising ↗";
    if (d === "decreasing") return "Falling ↘";
    if (d === "stable") return "Steady →";
    return "Needs more data";
  }

  function renderPrimaryPredictionTrendSection(outlook, regionalTrends) {
    const {
      hasNationalTrends,
      activeScope,
      districts,
      diseases,
      selectedDistrict,
      selectedDisease,
      primary,
      horizons,
      selectedHorizonObj,
      activeHorizonKey,
      activeForecastPoints
    } = filterPatientDiseaseSeries(outlook, regionalTrends);
    const fcToPlot = activeForecastPoints || [];
    const nowcast = primary?.currentNowcast || null;
    const firstFc = fcToPlot?.[0] || null;
    const hasReliableNowcast = Boolean(nowcast?.reliable && Number.isFinite(Number(nowcast?.estimatedCurrentCases)));
    const isNational = primary?.geographicScope === "NATIONAL" || activeScope === "national";
    const scopeText = isNational
      ? "India National (Admin0)"
      : `${primary?.district || "District"}, ${primary?.state || "Karnataka"}`;

    return `
      <section class="predictai-panel predictai-hero-graph predictai-animate-in" aria-label="Disease Prediction Trends">
        <div class="predictai-rec-head">
          <div>
            <h1 class="predictai-main-heading">Disease Prediction Trends</h1>
            <p class="predictai-muted" style="font-size:14px;">See estimated current disease activity (NOW) and predicted future trends.</p>
          </div>
          <div class="predictai-badge-row">
            ${hasNationalTrends ? `
              <div class="predictai-horizon-bar" role="group" aria-label="Geographic surveillance scope" style="margin:0;">
                <button type="button" class="predictai-horizon-pill ${activeScope === "district" ? "is-active" : ""}" data-predictai-scope="district">Karnataka District</button>
                <button type="button" class="predictai-horizon-pill ${activeScope === "national" ? "is-active" : ""}" data-predictai-scope="national">India National (Weekly)</button>
              </div>
            ` : ""}
            <select class="predictai-mini-select" aria-label="Choose disease" data-predictai-action="analytics-disease">
              <option value="ALL" ${selectedDisease === "ALL" ? "selected" : ""}>All Diseases</option>
              ${diseases.map(dn => `<option value="${escapeHtml(dn)}" ${selectedDisease === dn ? "selected" : ""}>${escapeHtml(dn)}</option>`).join("")}
            </select>
            ${isNational ? "" : `
              <select class="predictai-mini-select" aria-label="Choose region" data-predictai-action="analytics-district">
                <option value="ALL" ${selectedDistrict === "ALL" ? "selected" : ""}>All Areas (${districts.length})</option>
                ${districts.map(dist => `<option value="${escapeHtml(dist)}" ${selectedDistrict === dist ? "selected" : ""}>${escapeHtml(dist)}</option>`).join("")}
              </select>
            `}
          </div>
        </div>

        ${isNational ? `
          <div class="predictai-state" role="note" style="margin-bottom:8px;">
            <strong>Geographic Scope — India National (Admin0):</strong> Showing national weekly WHO FluNet respiratory surveillance (latest week: ${escapeHtml(primary?.latestPeriod || "N/A")}). These are <strong>India-wide</strong> sentinel counts — never specific to Bengaluru or Mysuru districts.
          </div>
        ` : ""}

        ${horizons.length ? `
          <div class="predictai-horizon-bar" role="group" aria-label="Choose future prediction window">
            <span class="predictai-muted" style="font-weight:700;font-size:12.5px;">Prediction Window:</span>
            ${horizons.map(h => `
              <button type="button"
                class="predictai-horizon-pill ${h.supported && h.key === activeHorizonKey ? "is-active" : ""}"
                data-predictai-horizon="${escapeHtml(h.key)}"
                ${h.supported ? "" : `disabled title="${escapeHtml(h.unsupportedReason || "Needs more frequent records")}"`}>
                ${escapeHtml(h.label)}${h.supported ? "" : " (Locked)"}
              </button>
            `).join("")}
          </div>
        ` : ""}

        ${state.patient.loading && !outlook
          ? `<div class="predictai-skeleton-box" aria-hidden="true"></div>`
          : (primary ? `
            <div class="predictai-chart-card is-primary-chart">
              <div class="predictai-rec-head">
                <strong>${escapeHtml(primary.diseaseName)} · ${escapeHtml(primary.district)}, ${escapeHtml(primary.state)} (${escapeHtml(primary.cadence === "annual" ? "Yearly dataset" : `${primary.cadence} dataset`)})</strong>
                <div class="predictai-badge-row">
                  <span class="predictai-tag ${isNational ? "is-public" : "is-historical"}">${escapeHtml(isNational ? "Scope: India National (Admin0)" : "Scope: Karnataka District")}</span>
                  <span class="predictai-tag is-public">Latest obs: ${escapeHtml(primary.latestPeriod || "N/A")}</span>
                  ${hasReliableNowcast
                    ? `<span class="predictai-tag is-live">NOW: ~${escapeHtml(Math.round(nowcast.estimatedCurrentCases))} cases</span>`
                    : `<span class="predictai-tag is-public">NOW: Unavailable</span>`}
                  ${firstFc ? `<span class="predictai-tag is-forecast">Future (${escapeHtml(selectedHorizonObj?.label || "Horizon")}): starts ${escapeHtml(firstFc.date)}</span>` : ""}
                </div>
              </div>
              ${!hasReliableNowcast ? `
                <div class="predictai-state is-warning" role="status" style="margin-bottom:6px;">
                  <strong>Current detection unavailable — recent data is insufficient.</strong>
                  <span>${escapeHtml(nowcast?.confidenceNote || "Historical data is retained for model training and validation, not substituted as current disease activity.")}</span>
                </div>
              ` : ""}
              ${core.buildSvgCurrentFutureChart({
                currentEstimate: nowcast,
                forecasts: fcToPlot,
                horizonLabel: selectedHorizonObj?.label || "Future",
                title: "Current Disease Detection (NOW) to Future Prediction",
                yUnit: isNational ? "Detections" : "Cases",
                scopeText
              })}
              <div class="predictai-legend">
                ${hasReliableNowcast ? `<span><i class="predictai-dot is-nowcast"></i> Current Estimated Activity (NOW)</span>` : ""}
                <span><i class="predictai-dot is-fc"></i> Future Predicted Activity</span>
                <span><i class="predictai-dot is-ci"></i> Possible Range (80% Uncertainty)</span>
              </div>
              <p class="predictai-muted" style="margin:0;color:var(--cs-midnight,#101B35);font-weight:500;">
                ${hasReliableNowcast
                  ? "Amber pulse shows current estimated activity at NOW; dashed teal continues into the future with its uncertainty range."
                  : "Historical records stay in the training & validation pipeline below. Sub-annual windows stay locked unless recent weekly or monthly records are uploaded."}
              </p>
              <div id="predictaiChartTooltip" class="predictai-tooltip-bar" role="status" aria-live="polite">Move over or tap any NOW or FUTURE dot on the chart to see exact predicted numbers.</div>
            </div>
          ` : `<div class="predictai-chart-empty">No regional disease trends loaded yet for this area.</div>`)}
      </section>
    `;
  }

  function renderCurrentAndFuturePredictionCards(outlook, regionalTrends) {
    const { primary, selectedHorizonObj, activeForecastPoints } = filterPatientDiseaseSeries(outlook, regionalTrends);
    if (!primary) return "";
    const nowcast = primary.currentNowcast || {};
    const future = primary.futurePrediction || {};
    const isNowReliable = Boolean(nowcast.reliable);
    const hasFuture = activeForecastPoints.length > 0;
    const peakWindow = selectedHorizonObj?.peakActivityWindow || future.peakActivityWindow || null;
    const firstFc = activeForecastPoints[0] || null;
    const lastFc = activeForecastPoints[activeForecastPoints.length - 1] || null;

    return `
      <section class="predictai-dual-grid predictai-animate-in" aria-label="Current and Future Disease Predictions">
        <article class="predictai-panel predictai-dual-card">
          <div class="predictai-rec-head">
            <div>
              <span class="predictai-tag ${isNowReliable ? "is-live" : "is-public"}">Engine A · Present</span>
              <h2 style="margin-top:6px;">Current Disease Situation</h2>
            </div>
            <span class="predictai-muted" style="font-size:12px;">Updated: ${escapeHtml(nowcast.estimatedAtDate || "Latest")}</span>
          </div>

          ${isNowReliable ? `
            <div class="predictai-dual-stat">
              <strong>~${escapeHtml(Math.round(nowcast.estimatedCurrentCases))} cases</strong>
              <span>Current estimated activity for ${escapeHtml(primary.diseaseName)} in ${escapeHtml(primary.district)}</span>
            </div>
            <div class="predictai-badge-row">
              <span class="predictai-tag is-historical">Trend: ${escapeHtml(formatPlainTrendDirection(nowcast.activityTrend))}</span>
              <span class="predictai-tag is-public">Possible range: ${escapeHtml(Math.round(nowcast.lower80 ?? 0))} – ${escapeHtml(Math.round(nowcast.upper80 ?? 0))}</span>
              ${nowcast.estimatedIncidencePer100k != null ? `<span class="predictai-tag is-public">${escapeHtml(nowcast.estimatedIncidencePer100k)} per 100k</span>` : ""}
            </div>
            <p class="predictai-muted" style="margin:0;">${escapeHtml(nowcast.explanationPlain || "")}</p>
          ` : `
            <div class="predictai-state is-warning" role="status">
              <strong>Current detection unavailable — recent data is insufficient.</strong>
              <span>Last verified public record: <strong>${escapeHtml(primary.latestObservedCases ?? "N/A")}</strong> cases dated ${escapeHtml(nowcast.latestObservedDate || primary.latestPeriod || "N/A")} (${escapeHtml(primary.cadence)} reporting — kept for model training, not substituted as current activity).</span>
            </div>
            <p class="predictai-muted" style="margin:0;">${escapeHtml(nowcast.confidenceNote || "Weekly or monthly health updates are needed before current today activity can be estimated reliably.")}</p>
          `}
        </article>

        <article class="predictai-panel predictai-dual-card">
          <div class="predictai-rec-head">
            <div>
              <span class="predictai-tag is-forecast">Engine B · Forecast</span>
              <h2 style="margin-top:6px;">Future Disease Prediction</h2>
            </div>
            <span class="predictai-tag is-public">${escapeHtml(selectedHorizonObj?.label || (primary.cadence === "annual" ? "Annual Outlook" : "Upcoming Window"))}</span>
          </div>

          ${hasFuture ? `
            <div class="predictai-dual-stat">
              <strong>~${escapeHtml(Math.round(firstFc.predictedCases))} ${activeForecastPoints.length > 1 ? `to ${escapeHtml(Math.round(lastFc.predictedCases))}` : ""} cases</strong>
              <span>Predicted ${escapeHtml(primary.diseaseName)} range from ${escapeHtml(firstFc.date)} to ${escapeHtml(lastFc.date)}</span>
            </div>
            <div class="predictai-badge-row">
              <span class="predictai-tag is-forecast">Expected direction: ${escapeHtml(formatPlainTrendDirection(selectedHorizonObj?.expectedTrend || future.expectedTrend))}</span>
              ${peakWindow && Number.isFinite(Number(peakWindow.predictedCases ?? peakWindow.predictedValue)) ? `<span class="predictai-tag is-public">Peak expected: ${escapeHtml(peakWindow.date)} (~${escapeHtml(Math.round(peakWindow.predictedCases ?? peakWindow.predictedValue))})</span>` : ""}
            </div>
            <p class="predictai-muted" style="margin:0;">${escapeHtml(selectedHorizonObj?.summaryPlainText || future.summaryPlainText || "Multi-step model projection using past historical patterns.")}</p>
            ${primary.cadence === "annual" ? `<small class="predictai-muted">Note: Sub-annual horizons (7d, 14d, 30d, 3m, 6m) remain locked because public records are yearly totals, not weekly counts.</small>` : ""}
          ` : `
            <div class="predictai-state is-warning">
              <strong>Future forecast unavailable for this cadence or history depth</strong>
              <span>${escapeHtml(future.summaryPlainText || "More historical records are needed before generating a future forecast.")}</span>
            </div>
          `}
        </article>
      </section>
    `;
  }

  function renderPopulationPulseRiskCard(outlook, regionalTrends) {
    const { primary } = filterPatientDiseaseSeries(outlook, regionalTrends);
    if (!primary) return "";
    const nowcast = primary.currentNowcast || {};
    const tier = getPopulationRiskTierMeta(nowcast.riskLevel);
    const levels = [
      { id: "low", label: "Low" },
      { id: "moderate", label: "Moderate" },
      { id: "high", label: "High" },
      { id: "very-high", label: "Very High" }
    ];

    return `
      <section class="predictai-panel predictai-pulse-card predictai-animate-in ${tier.css}" aria-label="Regional Disease Pulse Indicator">
        <div class="predictai-rec-head">
          <div style="display:flex;align-items:center;gap:12px;">
            <div class="predictai-pulse-wave-wrap" aria-hidden="true">
              <svg class="predictai-heartbeat-svg" viewBox="0 0 160 28">
                <polyline class="predictai-heartbeat-line" fill="none" stroke="${tier.stroke}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" points="2,14 28,14 36,6 44,23 52,3 60,21 67,14 96,14 103,8 110,20 117,14 158,14" />
              </svg>
            </div>
            <div>
              <h2 style="margin:0;">Simple Risk Summary — ${escapeHtml(tier.label)}</h2>
              <p class="predictai-muted" style="margin:2px 0 0;">${escapeHtml(tier.plain)}</p>
            </div>
          </div>
          <span class="predictai-tag ${tier.css}">${escapeHtml(primary.diseaseName)} · ${escapeHtml(primary.district)}</span>
        </div>

        <div class="predictai-pulse-scale" role="list" aria-label="Population disease risk levels">
          ${levels.map(lv => `
            <div role="listitem" class="predictai-pulse-step is-${lv.id} ${tier.key === lv.id ? "is-active" : ""}">
              <span>${escapeHtml(lv.label)}</span>
            </div>
          `).join("")}
        </div>
        <small class="predictai-muted">Derived strictly from recorded surveillance burden and trend thresholds (Low, Moderate, High, Very High) — never an invented percentage accuracy or personal diagnosis.</small>
      </section>
    `;
  }

  function renderPredictionDriversSection(outlook, regionalTrends) {
    const { primary } = filterPatientDiseaseSeries(outlook, regionalTrends);
    if (!primary) return "";
    const factors = primary.currentNowcast?.influencingFactors || [];
    const comp = primary.completeness || {};
    const winner = primary.modelComparison?.selectedModelName || primary.modelName;

    return `
      <section class="predictai-panel predictai-animate-in" aria-label="Why the Prediction Is Changing">
        <div class="predictai-rec-head">
          <div>
            <h2>Why the Prediction Is Changing</h2>
            <p class="predictai-muted">Plain reasons behind the numbers shown above, based only on verified data.</p>
          </div>
          ${winner ? `<span class="predictai-tag is-public">Selected Model: ${escapeHtml(winner)}</span>` : ""}
        </div>
        <div class="predictai-rec-grid">
          <div class="predictai-rec-box">
            <strong>Key Local &amp; Data Signals</strong>
            <ul>
              ${factors.length
                ? factors.map(f => `<li>${escapeHtml(f)}</li>`).join("")
                : `<li>Based on ${escapeHtml(primary.observationsCount)} verified historical public records ending ${escapeHtml(primary.latestPeriod)}.</li>`}
              ${primary.population ? `<li>District population context used: ${escapeHtml(Number(primary.population).toLocaleString())} residents (${primary.latestIncidencePer100k != null ? `${escapeHtml(primary.latestIncidencePer100k)} cases per 100,000` : "incidence tracked"}).</li>` : ""}
            </ul>
          </div>
          <div class="predictai-rec-box">
            <strong>Seasonal Weather &amp; Reporting Quality</strong>
            <ul>
              <li>Reporting summary: ${escapeHtml(comp.totalPoints ?? primary.observationsCount)} verified ${escapeHtml(comp.cadence || primary.cadence)} record(s) from ${escapeHtml(comp.firstDate || primary.latestPeriod)} to ${escapeHtml(comp.latestDate || primary.latestPeriod)}${comp.missingStepCount ? ` (${comp.missingStepCount} missing step(s) handled)` : ""}.</li>
              <li>${escapeHtml(comp.hasWeatherFeatures ? "Historical temperature, rainfall, and humidity observations were aligned with disease records." : "Seasonal monsoon and temperature context shown in Community Health Trends below.")}</li>
              <li>Reporting delay: ${escapeHtml(primary.currentNowcast?.reportingDelayDays != null ? `${primary.currentNowcast.reportingDelayDays} days since last verified period ended.` : "Tracked automatically.")}</li>
            </ul>
          </div>
        </div>
      </section>
    `;
  }

  function renderDiseaseAnalyticsSection(outlook, regionalTrends) {
    const activeTab = state.patient.analyticsTab || "compare";
    const effectiveTab = ["compare", "heatmap", "regional"].includes(activeTab) ? activeTab : "compare";
    const { allTrends, selectedDistrict, selectedDisease, filtered } = filterPatientDiseaseSeries(outlook, regionalTrends);

    const monthlyCli = outlook?.weatherSummary?.historicalClimateMonthly || [];
    const fc14 = outlook?.weatherSummary?.upcoming14Day || [];

    let advancedChartHtml = "";
    if (effectiveTab === "compare") {
      const byDiseaseMap = new Map();
      filtered.forEach(t => {
        const cur = byDiseaseMap.get(t.diseaseName) || { label: t.diseaseName, value: 0, meta: t.latestPeriod };
        cur.value += Number(t.latestObservedCases || 0);
        byDiseaseMap.set(t.diseaseName, cur);
      });
      advancedChartHtml = `<div class="predictai-chart-card">
        <strong>Comparing Reported Diseases (${selectedDistrict === "ALL" ? "All Listed Areas" : escapeHtml(selectedDistrict)})</strong>
        ${core.buildSvgComparisonChart({ items: Array.from(byDiseaseMap.values()), title: "Disease Case Comparison", unit: "cases" })}
        <p class="predictai-muted" style="margin:0;">Shows yearly totals for diseases currently present in public health records.</p>
      </div>`;
    } else if (effectiveTab === "heatmap") {
      advancedChartHtml = `<div class="predictai-chart-card">
        <strong>Yearly Activity Table (No Invented Monthly Numbers)</strong>
        ${core.buildSeasonalHeatmapHtml({ trends: filtered })}
      </div>`;
    } else {
      const byDistrictMap = new Map();
      allTrends
        .filter(t => selectedDisease === "ALL" || t.diseaseName === selectedDisease)
        .forEach(t => {
          const cur = byDistrictMap.get(t.district) || { label: t.district, value: 0, meta: t.latestPeriod, accent: "#173F78" };
          cur.value += Number(t.latestObservedCases || 0);
          byDistrictMap.set(t.district, cur);
        });
      const ranked = Array.from(byDistrictMap.values()).sort((a, b) => b.value - a.value).slice(0, 10);
      advancedChartHtml = `<div class="predictai-chart-card">
        <strong>Comparing Areas / Districts (${selectedDisease === "ALL" ? "All Tracked Diseases" : escapeHtml(selectedDisease)})</strong>
        ${core.buildSvgComparisonChart({ items: ranked, title: "District Surveillance Comparison", unit: "cases" })}
        <p class="predictai-muted" style="margin:0;">Higher bars mean more cases were recorded in that district during the last report period.</p>
      </div>`;
    }

    return `
      <section class="predictai-panel predictai-animate-in" aria-label="Community Health Trends">
        <div class="predictai-rec-head">
          <div>
            <h2>Community Health Trends — ${escapeHtml(outlook?.city?.name || "Bengaluru")}</h2>
            <p class="predictai-muted">Weather patterns and local disease reports help explain seasonal health risks.</p>
          </div>
          <span class="predictai-tag is-public">${escapeHtml(outlook?.season?.label || "Regional Weather")}</span>
        </div>

        <div class="predictai-chart-card">
          <strong>Seasonal Weather &amp; Rain Pattern</strong>
          ${core.buildSvgWeatherClimateChart({ monthlyClimate: monthlyCli, forecast14: fc14, title: "Seasonal Rainfall and Temperature Pattern" })}
          <div class="predictai-legend">
            <span><i class="predictai-dot is-obs"></i> Monthly Average Rain (mm)</span>
            <span><i class="predictai-dot is-temp"></i> Monthly Average Heat (°C)</span>
          </div>
          <p class="predictai-muted" style="margin:0;">Warm, rainy months often bring more mosquito-spread illnesses; cooler dry months often bring more colds and coughs.</p>
          ${fc14.length ? `<small class="predictai-muted">Next 14 days outlook (${escapeHtml(fc14[0].date)} to ${escapeHtml(fc14[fc14.length - 1].date)}): Max ${escapeHtml(fc14[0].tempMaxC ?? "N/A")}°C / Min ${escapeHtml(fc14[0].tempMinC ?? "N/A")}°C${fc14[0].rhMeanPct != null ? ` · Humidity ${escapeHtml(fc14[0].rhMeanPct)}%` : ""}</small>` : ""}
        </div>

        <details class="predictai-accordion" style="margin-top:10px;">
          <summary class="predictai-accordion-summary">
            <div class="predictai-accordion-title">
              <strong>Explore More Health Trends</strong>
              <span class="predictai-muted">Compare diseases, inspect yearly tables, and compare different districts</span>
            </div>
            <span class="predictai-chevron" aria-hidden="true">▾</span>
          </summary>
          <div class="predictai-accordion-body">
            <nav class="predictai-tabs" aria-label="Additional Community Health Charts">
              ${[
                ["compare", "Disease Comparison"],
                ["heatmap", "Yearly Activity Table"],
                ["regional", "Regional Comparison"]
              ].map(([k, lbl]) => `<button type="button" class="predictai-tab-btn ${effectiveTab === k ? "is-active" : ""}" data-predictai-analytics-tab="${k}">${escapeHtml(lbl)}</button>`).join("")}
            </nav>
            ${advancedChartHtml}
          </div>
        </details>
      </section>
    `;
  }

  function renderAboutPredictionSection(outlook, assessment, regionalTrends) {
    const trans = assessment?.modelTransparency || {};
    const { primary } = filterPatientDiseaseSeries(outlook, regionalTrends || []);
    const mc = primary?.modelComparison || null;
    const evalModels = mc?.evaluatedModels || [];
    const valWin = mc?.validationWindow || null;

    return `
      <section class="predictai-panel predictai-animate-in" aria-label="About This Prediction">
        <details class="predictai-accordion">
          <summary class="predictai-accordion-summary">
            <div class="predictai-accordion-title">
              <strong>About this prediction</strong>
              <span class="predictai-muted">Data sources, freshness, walk-forward model comparison &amp; clinical safety limits.</span>
            </div>
            <span class="predictai-chevron" aria-hidden="true">▾</span>
          </summary>
          <div class="predictai-accordion-body">
            <div class="predictai-rec-grid">
              <div class="predictai-rec-box">
                <strong>Where This Information Comes From</strong>
                <ul>
                  <li>Public Karnataka district surveillance records (Dengue, Chikungunya &amp; dynamically uploaded disease datasets).</li>
                  <li>NASA POWER multi-year weather history and Open-Meteo 14-day weather forecasts.</li>
                  <li>WHO child growth, WHO emergency danger signs, and national immunization rules.</li>
                </ul>
              </div>
              <div class="predictai-rec-box">
                <strong>Dates, Freshness &amp; Limits</strong>
                <ul>
                  <li>${escapeHtml(outlook?.dataCompletenessNote || "District totals represent historical public records, not guaranteed live hospital counts.")}</li>
                  <li>${escapeHtml(trans.probabilityNote || "Personal disease percentages (%) are not shown because CareSphere does not guess disease chances without doctor tests.")}</li>
                  <li>${escapeHtml(primary?.currentNowcast?.confidenceNote || "Forecast shaded ranges are clamped at 0 or above because case counts cannot be negative.")}</li>
                </ul>
              </div>
            </div>

            ${evalModels.length ? `
              <div class="predictai-rec-box" style="margin-top:10px;">
                <strong>Technical Model Arena (${escapeHtml(primary?.diseaseName || "Selected Series")} · Winning Model: ${escapeHtml(mc.selectedModelName)})</strong>
                ${valWin ? `<p class="predictai-muted" style="margin:4px 0 8px;">Chronological walk-forward backtest across ${escapeHtml(valWin.originsEvaluated)} origin(s) (${escapeHtml(valWin.validationStart)} to ${escapeHtml(valWin.validationEnd)}; baseline: ${escapeHtml(mc.baselineModelName)}).</p>` : ""}
                <div class="predictai-table-scroll">
                  <table class="predictai-model-table">
                    <thead>
                      <tr>
                        <th>Model</th>
                        <th>MAE</th>
                        <th>RMSE</th>
                        <th>WAPE</th>
                        <th>MASE</th>
                        <th>80% Interval Coverage</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${evalModels.map(m => `
                        <tr class="${m.key === mc.selectedKey ? "is-winner" : ""}">
                          <td><strong>${escapeHtml(m.modelName)}</strong>${m.key === mc.selectedKey ? ` <span class="predictai-tag is-live">Selected</span>` : ""}</td>
                          <td>${escapeHtml(m.mae ?? "N/A")}</td>
                          <td>${escapeHtml(m.rmse ?? "N/A")}</td>
                          <td>${m.wape != null ? `${escapeHtml(m.wape)}%` : "N/A"}</td>
                          <td>${escapeHtml(m.mase ?? "N/A")}</td>
                          <td>${m.calibrationCoverage != null ? `${escapeHtml(Math.round(m.calibrationCoverage * 100))}%` : "N/A"}</td>
                        </tr>
                      `).join("")}
                    </tbody>
                  </table>
                </div>
              </div>
            ` : ""}

            <p style="margin:8px 0 0;font-weight:600;">PredictAI provides health guidance. It does not replace a doctor or confirm a medical diagnosis.</p>
          </div>
        </details>
      </section>
    `;
  }

  function renderPatientWorkspace(options = {}) {
    const client = api();
    const user = client?.getUser?.();
    const isAuthPatient = Boolean(client?.getToken?.() && String(user?.role || "").toUpperCase() === "PATIENT");
    const cityId = options.cityId || user?.cityId || "bengaluru";
    const lang = options.lang || document.documentElement.lang || "en";
    const desiredKey = `${isAuthPatient ? "auth" : "anon"}|${state.patient.selectedDependentId}|${cityId}|${lang}`;

    if (!options.skipFetchIfSame && state.patient.loadedKey !== desiredKey && !state.patient.loading) {
      Promise.resolve().then(() => loadPatientData(cityId, lang));
    }

    const summary = state.patient.summary;
    const outlook = summary?.environmentalOutlook || state.patient.outlook;
    const regionalTrends = summary?.regionalDiseaseTrends || outlook?.regionalDiseaseTrends || [];
    const vaultConsent = state.patient.consents.find(c => !c.dependentId && c.scope === "VAULT_PERSONALISATION");
    const vaultConsentChecked = Boolean(vaultConsent?.granted && !vaultConsent?.revokedAt);
    const emergencyAlerts = collectUniqueEscalationAlerts(state.patient.lastEscalation, summary?.urgentEscalations);
    const hasEmergency = emergencyAlerts.length > 0;

    return `
      <section class="predictai-experience" data-predictai-view="patient" aria-label="Disease Predictor">
        <div class="predictai-topbar-strip">
          <div class="predictai-brand">
            <div class="predictai-logo" aria-hidden="true">AI</div>
            <div class="predictai-copy">
              <strong>Disease Predictor</strong>
              <small>${escapeHtml(outlook?.city?.name || "Bengaluru")} · Easy health check &amp; local risk guide</small>
            </div>
          </div>
          <div class="predictai-badge-row">
            ${hasEmergency ? `<a class="button emergency small" href="#predictaiEmergencySection">🚨 Emergency Alert Active ↓</a>` : ""}
            <button class="button ghost small" type="button" data-predictai-action="refresh-patient">↻ Refresh</button>
          </div>
        </div>

        ${state.patient.error ? `<div class="predictai-state is-error" role="alert">${escapeHtml(state.patient.error)}</div>` : ""}
        ${state.patient.statusMsg ? `<div class="predictai-state">${escapeHtml(state.patient.statusMsg)}</div>` : ""}

        ${renderPrimaryPredictionTrendSection(outlook, regionalTrends)}

        ${renderCurrentAndFuturePredictionCards(outlook, regionalTrends)}

        ${renderPopulationPulseRiskCard(outlook, regionalTrends)}

        ${renderPredictionDriversSection(outlook, regionalTrends)}

        ${renderDiseaseAnalyticsSection(outlook, regionalTrends)}

        ${renderPatientOverviewCards({ summary, outlook, trends: regionalTrends, isAuthPatient, vaultConsentChecked })}

        ${hasEmergency ? renderEscalationBanner(null, emergencyAlerts) : ""}

        ${isAuthPatient ? `
          <section class="predictai-panel predictai-animate-in" aria-label="Personalisation and Guardian Profile Controls">
            <div class="predictai-rec-head">
              <div>
                <h3>Whose health check is this?</h3>
                <p class="predictai-muted">Choose whose health information you want to use.</p>
              </div>
              <div class="predictai-badge-row">
                <button class="button ghost small" type="button" data-predictai-action="toggle-dependent-form">＋ Add Child Profile</button>
                <button class="button ghost small" type="button" data-predictai-action="toggle-clinical-form">Update Health History</button>
              </div>
            </div>

            <div class="predictai-form-grid">
              <label>
                Active Health Profile
                <select data-predictai-action="select-dependent">
                  <option value="" ${!state.patient.selectedDependentId ? "selected" : ""}>My Own Profile (${escapeHtml(user?.profile?.fullName || "Self")})</option>
                  ${state.patient.dependents.map(d => `<option value="${escapeHtml(d.id)}" ${state.patient.selectedDependentId === d.id ? "selected" : ""}>Child: ${escapeHtml(d.displayName)} (${escapeHtml(d.ageGroup?.label || "Minor")})</option>`).join("")}
                </select>
              </label>
              <div style="display:flex;align-items:end;">
                <label class="predictai-check-row predictai-consent-card ${vaultConsentChecked ? "is-granted" : ""}">
                  <input type="checkbox" data-predictai-action="toggle-vault-consent" ${vaultConsentChecked ? "checked" : ""}>
                  <span>Allow PredictAI to privately use your approved health information.</span>
                  <span class="predictai-tag ${vaultConsentChecked ? "is-live" : "is-public"}">${vaultConsentChecked ? "Allowed" : "Off"}</span>
                </label>
              </div>
            </div>

            ${state.patient.showDependentForm ? `
              <form class="predictai-form" data-predictai-form="add-dependent" style="border-top:1px solid var(--cs-border,#E2E8F0);padding-top:14px;">
                <h4>Add a Child Profile (0–17 years)</h4>
                <div class="predictai-form-grid">
                  <label>Child Name<input name="displayName" required maxlength="120" placeholder="Child's name"></label>
                  <label>Date of Birth<input name="dateOfBirth" type="date" required></label>
                  <label>Boy or Girl (for growth chart)<select name="gender" required><option value="female">Female</option><option value="male">Male</option></select></label>
                  <label>Your Relationship<select name="relationship" required><option value="MOTHER">Mother</option><option value="FATHER">Father</option><option value="LEGAL_GUARDIAN">Legal Guardian</option></select></label>
                  <label>Birth Weeks (optional)<input name="gestationalWeeks" type="number" min="22" max="44" placeholder="e.g. 38"></label>
                  <label>Birth Weight in Grams (optional)<input name="birthWeightGrams" type="number" min="400" max="6500" placeholder="e.g. 3100"></label>
                  <label>Feeding Type (optional)<input name="feedingMode" maxlength="60" placeholder="e.g. Breastfeeding or family food"></label>
                  <label>Known Allergies (optional)<input name="allergies" maxlength="250" placeholder="e.g. Peanuts or none"></label>
                  <label>Existing Conditions (optional)<input name="chronicConditions" maxlength="250" placeholder="e.g. Asthma or none"></label>
                  <label>Notes for Doctor (optional)<input name="neonatalNotes" maxlength="300" placeholder="Optional note"></label>
                </div>
                <label class="predictai-check-row" style="margin:8px 0;">
                  <input type="checkbox" name="guardianConsentGiven" required>
                  <span>I am the child's parent or guardian and agree to save this child profile privately in CareSphere.</span>
                </label>
                <button class="button small" type="submit">Save Child Profile</button>
              </form>
            ` : ""}

            ${state.patient.showClinicalForm ? `
              <form class="predictai-form" data-predictai-form="clinical-context" style="border-top:1px solid var(--cs-border,#E2E8F0);padding-top:14px;">
                <h4>Important Health History (Optional)</h4>
                <p class="predictai-muted">Past cancer history is kept separate from ongoing cancer or immunity treatment.</p>
                <div class="predictai-form-grid">
                  <label class="predictai-check-row"><input type="checkbox" name="hasPriorCancerHistory"><span>Had cancer in the past (not active now)</span></label>
                  <label class="predictai-check-row"><input type="checkbox" name="inActiveCancerTreatment"><span>Currently having cancer treatment</span></label>
                  <label class="predictai-check-row"><input type="checkbox" name="documentedImmunosuppression"><span>Weakened immunity (doctor-noted)</span></label>
                  <label class="predictai-check-row"><input type="checkbox" name="isPregnant"><span>Currently pregnant</span></label>
                </div>
                <button class="button small" type="submit" style="margin-top:8px;">Save Health History</button>
              </form>
            ` : ""}
          </section>

          ${renderGuidedAssessmentWizard()}
          ${renderDiseaseAssessmentResults(state.patient.assessmentResult)}
        ` : `
          <div class="predictai-state is-warning">
            <strong>Sign in as a Patient to take your personal 7-step health check</strong>
            <span>Above you can already see local Disease Prediction Trends. Sign in to check personal symptoms, family child profiles, and daily tips.</span>
          </div>
        `}

        ${summary?.recommendations?.length ? `
          <section class="predictai-panel predictai-animate-in" aria-label="Preventive Health Guidance">
            <div class="predictai-rec-head">
              <div>
                <h2>Preventive Health Guidance (${summary.recommendations.length})</h2>
                <p class="predictai-muted">Simple everyday steps tailored to your age, profile, and local weather.</p>
              </div>
              <span class="predictai-tag is-live">Everyday Safety Tips</span>
            </div>
            ${summary.recommendations.map((card, i) => renderRecommendationCard(card, i)).join("")}
          </section>
        ` : ""}

        ${renderPaediatricSection(summary)}
        ${renderAboutPredictionSection(outlook, state.patient.assessmentResult, regionalTrends)}
      </section>
    `;
  }

  // ====================================================================
  // 2. DOCTOR VIEW: PREDICTOR (CLINICAL DECISION SUPPORT)
  // ====================================================================

  async function loadDoctorData(opts = {}) {
    const client = api();
    if (!client || state.doctor.loading) return;

    state.doctor.loading = true;
    state.doctor.error = "";
    refreshView();

    try {
      const user = client.getUser?.();
      if (!client.getToken?.() || String(user?.role || "").toUpperCase() !== "DOCTOR") {
        state.doctor.report = null;
        state.doctor.error = "Verified Doctor authentication is required to access clinical patient intelligence and decision support.";
        state.doctor.loadedKey = "doctor|anon";
        return;
      }

      const res = await client.getPredictDoctorPredictor({
        patientId: opts.patientId !== undefined ? opts.patientId : state.doctor.selectedPatientId,
        accessPassCode: opts.accessPassCode || "",
        cityId: state.doctor.cityFilter
      });
      if (res.success) {
        state.doctor.report = res.data;
        if (res.data?.recordedClinicalFacts?.patientSummary?.patientId) {
          state.doctor.selectedPatientId = res.data.recordedClinicalFacts.patientSummary.patientId;
        }
      } else {
        state.doctor.error = res.error || "Unable to load Doctor Predictor report.";
      }
      state.doctor.loadedKey = `doctor|${state.doctor.selectedPatientId}|${state.doctor.cityFilter}`;
    } catch (err) {
      state.doctor.error = err.message || "Failed to load Doctor Predictor service.";
    } finally {
      state.doctor.loading = false;
      refreshView();
    }
  }

  function renderDoctorWorkspace(options = {}) {
    const desiredKey = `doctor|${state.doctor.selectedPatientId}|${state.doctor.cityFilter}`;
    if (!options.skipFetchIfSame && state.doctor.loadedKey !== desiredKey && !state.doctor.loading) {
      Promise.resolve().then(() => loadDoctorData());
    }

    const r = state.doctor.report;
    const authList = r?.authorizedPatients || [];
    const facts = r?.recordedClinicalFacts;
    const envIntel = r?.populationAndEnvironmentalIntelligence;
    const ds = r?.clinicalDecisionSupportConsiderations;

    return `
      <section class="predictai-experience" data-predictai-view="doctor" aria-label="Predictor">
        <header class="predictai-header-card">
          <div class="predictai-brand">
            <div class="predictai-logo" aria-hidden="true">P</div>
            <div class="predictai-copy">
              <strong>Predictor</strong>
              <small>Doctor Clinical Decision-Support · Recorded Facts vs. Seasonal Forecasts</small>
            </div>
          </div>
          <div class="predictai-badge-row">
            ${renderDataTag("RECORDED_CLINICAL_FACT")}
            ${renderDataTag("PUBLIC_DATA")}
            ${renderDataTag("DECISION_SUPPORT_ONLY")}
            <button class="button ghost small" type="button" data-predictai-action="refresh-doctor">↻ Refresh</button>
          </div>
        </header>

        <div class="predictai-disclaimer" role="note">
          <strong>Clinician Governance:</strong> ${escapeHtml(ds?.clinicalSafetyPolicy || "CareSphere clearly separates recorded clinical facts from model/population forecasts. No automated diagnoses or prescriptions are generated.")}
        </div>

        ${state.doctor.error ? `<div class="predictai-state is-error" role="alert">${escapeHtml(state.doctor.error)}</div>` : ""}
        ${state.doctor.statusMsg ? `<div class="predictai-state">${escapeHtml(state.doctor.statusMsg)}</div>` : ""}
        ${state.doctor.loading ? `<div class="predictai-state" role="status">Loading authorized patient context and seasonal surveillance...</div>` : ""}

        <section class="predictai-panel">
          <h3>Authorized Patient Context & 6-Digit Access Pass</h3>
          <div class="predictai-form-grid">
            <label>
              Select Authorized Patient (${authList.length})
              <select data-predictai-action="doctor-select-patient">
                <option value="">Regional Disease Briefing Only (No Patient Selected)</option>
                ${authList.map(p => `<option value="${escapeHtml(p.patientId)}" ${state.doctor.selectedPatientId === p.patientId ? "selected" : ""}>${escapeHtml(p.fullName)} · ${escapeHtml(p.accessSource)} (${escapeHtml(p.scope)})</option>`).join("")}
              </select>
            </label>
            <form class="predictai-form" data-predictai-form="doctor-pass" style="display:flex;gap:8px;align-items:end;">
              <label style="flex:1;">Redeem Patient 6-Digit Access Pass<input name="accessPassCode" placeholder="e.g. CS-829143" maxlength="20"></label>
              <button class="button small" type="submit">Load Patient Context</button>
            </form>
          </div>
          ${!r?.patientSelected ? `<p class="predictai-muted">${escapeHtml(r?.clinicalGovernanceNote || "Only patients who granted an active Access Pass or Break-Glass grant appear here.")}</p>` : ""}
        </section>

        ${facts ? `
          <section class="predictai-panel" aria-label="Recorded Clinical Facts">
            <div class="predictai-rec-head">
              <div>
                <h2>Recorded Clinical Facts — ${escapeHtml(facts.patientSummary?.fullName || "Patient")}</h2>
                <p class="predictai-muted">${escapeHtml(facts.patientSummary?.ageGroup || "")} · Scope: ${escapeHtml(facts.accessScope)}</p>
              </div>
              ${renderDataTag("RECORDED_CLINICAL_FACT")}
            </div>
            <div class="predictai-section-grid">
              <div class="predictai-rec-box">
                <strong>Patient Baseline & Allergies</strong>
                <p>Blood Group: <strong>${escapeHtml(facts.bloodGroup)}</strong> · Allergies: <strong>${escapeHtml(facts.allergies)}</strong></p>
                <p>Chronic Conditions: ${escapeHtml(facts.chronicConditions)}</p>
                ${facts.oncologyAndImmuneContext ? `<p>Oncology History: <strong>${facts.oncologyAndImmuneContext.hasPriorCancerHistory ? "Prior cancer documented" : "None documented"}</strong> · Active Treatment: <strong>${facts.oncologyAndImmuneContext.inActiveCancerTreatment ? "YES" : "No"}</strong> · Immunosuppression: <strong>${facts.oncologyAndImmuneContext.documentedImmunosuppression ? "Documented" : "Not documented"}</strong></p>` : ""}
              </div>
              <div class="predictai-rec-box">
                <strong>Active Prescriptions, Labs &amp; Hospitalisations</strong>
                <p><strong>Prescriptions (${facts.activeAndRecentPrescriptions?.length || 0}):</strong> ${facts.activeAndRecentPrescriptions?.length ? facts.activeAndRecentPrescriptions.map(rx => `${escapeHtml(rx.medicationName)} ${escapeHtml(rx.strength)} (${escapeHtml(rx.dosage)})`).join("; ") : "None recorded"}</p>
                <p><strong>Lab Reports (${facts.labReports?.length || 0}):</strong> ${facts.labReports?.length ? facts.labReports.slice(0, 3).map(l => `${escapeHtml(l.recordDate)}: ${escapeHtml(l.title)}`).join("; ") : "None recorded"}</p>
                <p><strong>Hospitalisations / Discharge Summaries (${facts.hospitalisations?.length || 0}):</strong> ${facts.hospitalisations?.length ? facts.hospitalisations.slice(0, 3).map(h => `${escapeHtml(h.recordDate)}: ${escapeHtml(h.title)}`).join("; ") : "None recorded"}</p>
                <p><strong>All Clinical Records (${facts.diagnosesAndClinicalRecords?.length || 0}):</strong> ${facts.diagnosesAndClinicalRecords?.length ? facts.diagnosesAndClinicalRecords.slice(0, 4).map(rec => `${escapeHtml(rec.recordDate)}: ${escapeHtml(rec.recordType)} — ${escapeHtml(rec.title)}`).join("; ") : "None recorded"}</p>
              </div>
            </div>
          </section>
        ` : ""}

        ${ds ? `
          <section class="predictai-panel" aria-label="Clinical Decision-Support Considerations">
            <div class="predictai-rec-head">
              <h2>Clinical Decision-Support & Follow-Up Prompts</h2>
              ${renderDataTag("DECISION_SUPPORT_ONLY")}
            </div>
            ${renderEscalationBanner({ alerts: ds.escalationAlerts })}
            <div class="predictai-section-grid">
              ${(ds.considerations || []).map(c => `
                <article class="predictai-rec-box">
                  <span class="predictai-tag ${c.priority === "HIGH" ? "is-urgent" : "is-demo"}">${escapeHtml(c.priority)}</span>
                  <h4 style="margin:6px 0 4px;">${escapeHtml(c.title)}</h4>
                  <p class="predictai-muted">${escapeHtml(c.rationale)}</p>
                  <p style="margin:6px 0 0;"><strong>Follow-Up:</strong> ${escapeHtml(c.suggestedFollowUp)}</p>
                </article>
              `).join("")}
            </div>
          </section>
        ` : ""}

        ${envIntel ? `
          <section class="predictai-panel" aria-label="Regional Disease Intelligence">
            <div class="predictai-rec-head">
              <h2>Seasonal & Geographical Disease Intelligence — ${escapeHtml(envIntel.city?.name || "Bengaluru")}</h2>
              ${renderDataTag("FORECAST")}
            </div>
            <div class="predictai-section-grid">
              ${(envIntel.regionalDiseases || []).slice(0, 4).map(t => `
                <article class="predictai-chart-card">
                  <strong>${escapeHtml(t.diseaseName)} · ${escapeHtml(t.district)}</strong> (${renderDataTag(t.dataTag)})
                  ${core.buildSvgTrendChart({ historical: t.historicalSeries, forecasts: t.forecastPoints, title: t.diseaseName })}
                  <p class="predictai-muted">Latest (${escapeHtml(t.latestPeriod)}): ${escapeHtml(t.latestObservedCases)} · ${escapeHtml(t.forecastStatus)}</p>
                </article>
              `).join("") || `<p class="predictai-muted">No regional surveillance records loaded for this city yet.</p>`}
            </div>
          </section>
        ` : ""}
      </section>
    `;
  }

  // ====================================================================
  // 3. HOSPITAL MEMBER VIEW: PREDICTOR
  // ====================================================================

  async function loadHospitalData() {
    const client = api();
    if (!client || state.hospital.loading) return;

    state.hospital.loading = true;
    state.hospital.error = "";
    refreshView();

    try {
      const user = client.getUser?.();
      const roleUpper = String(user?.role || "").toUpperCase();
      if (!client.getToken?.() || !user || !["HOSPITAL_STAFF", "ADMINISTRATOR", "GOVERNMENT"].includes(roleUpper)) {
        state.hospital.overviewData = null;
        state.hospital.subModuleData = null;
        state.hospital.error = "Authorized Hospital Member authentication is required to view facility-level Predictor intelligence.";
        state.hospital.loadedKey = "hospital|anon";
        return;
      }

      if (state.hospital.activeTab === "overview") {
        const res = await client.getPredictHospitalPredictor({ cityId: state.hospital.cityFilter });
        if (res.success) state.hospital.overviewData = res.data;
        else state.hospital.error = res.error || "Unable to load Hospital Predictor overview.";
      } else {
        const res = await client.getPredictAdminModule(state.hospital.activeTab, { cityId: state.hospital.cityFilter });
        if (res.success) state.hospital.subModuleData = res.data;
        else state.hospital.error = res.error || "Unable to load hospital module data.";
      }
      state.hospital.loadedKey = `hospital|${state.hospital.activeTab}|${state.hospital.cityFilter}`;
    } catch (err) {
      state.hospital.error = err.message || "Failed to load Hospital Predictor service.";
    } finally {
      state.hospital.loading = false;
      refreshView();
    }
  }

  function renderHospitalWorkspace(options = {}) {
    const targetKey = `hospital|${state.hospital.activeTab}|${state.hospital.cityFilter}`;
    if (!options.skipFetchIfSame && state.hospital.loadedKey !== targetKey && !state.hospital.loading) {
      Promise.resolve().then(loadHospitalData);
    }

    const ov = state.hospital.overviewData;

    return `
      <section class="predictai-experience" data-predictai-view="hospital" aria-label="Predictor">
        <header class="predictai-header-card">
          <div class="predictai-brand">
            <div class="predictai-logo" aria-hidden="true">P</div>
            <div class="predictai-copy">
              <strong>Predictor</strong>
              <small>Hospital Member · Local Disease Activity, Demand Insights & Facility Modules</small>
            </div>
          </div>
          <div class="predictai-badge-row">
            ${renderDataTag("LIVE_DATA")}
            ${renderDataTag("PUBLIC_DATA")}
            ${renderDataTag("FORECAST")}
            <button class="button ghost small" type="button" data-predictai-action="refresh-hospital">↻ Refresh</button>
          </div>
        </header>

        <nav class="predictai-tabs" aria-label="Hospital Predictor Modules">
          ${HOSPITAL_MODULES.map(m => `<button type="button" class="predictai-tab-btn ${state.hospital.activeTab === m.key ? "is-active" : ""}" data-predictai-hospital-tab="${m.key}">${escapeHtml(m.label)}</button>`).join("")}
        </nav>

        ${state.hospital.error ? `<div class="predictai-state is-error" role="alert">${escapeHtml(state.hospital.error)}</div>` : ""}
        ${state.hospital.loading ? `<div class="predictai-state" role="status">Loading hospital-relevant disease trends and operational capacity...</div>` : ""}

        ${state.hospital.activeTab === "overview" && ov ? `
          <div class="predictai-disclaimer" role="note">${escapeHtml(ov.privacyNotice || "Facility-level intelligence only; private patient records are excluded.")}</div>
          <section class="predictai-panel">
            <h3>Hospital-Relevant Disease Activity & Demand Preparation</h3>
            <div class="predictai-section-grid">
              ${(ov.diseaseLinkedDemandInsights || []).map(item => `
                <article class="predictai-rec-box">
                  <strong>${escapeHtml(item.diseaseName)} · ${escapeHtml(item.district)} (${escapeHtml(item.category)})</strong>
                  <p style="margin:6px 0;">Observed (${escapeHtml(item.latestPeriod)}): <strong>${escapeHtml(item.latestObservedCases)}</strong>${item.forecastNextCases !== null ? ` → Next Forecast (${escapeHtml(item.forecastNextPeriod)}): <strong>${item.forecastNextCases}</strong>` : ""}</p>
                  <p class="predictai-muted">${escapeHtml(item.hospitalPrepFocus)}</p>
                </article>
              `).join("") || `<p class="predictai-muted">No regional disease trends matched yet.</p>`}
            </div>
          </section>
          <section class="predictai-panel">
            <h3>Hospital Capacity & Demand Snapshot (${renderDataTag("LIVE_DATA")})</h3>
            <div class="predictai-table-wrap"><table class="predictai-table"><thead><tr><th>Hospital</th><th>Beds Used</th><th>Doctors</th><th>Appointments</th><th>Ambulance Transfers</th></tr></thead><tbody>
              ${(ov.hospitalFacilitiesSnapshot || []).map(h => `<tr><td><strong>${escapeHtml(h.hospitalName)}</strong><br><small>${escapeHtml(h.hospitalType)}</small></td><td>${h.occupiedBeds}/${h.totalBeds} (${h.utilizationPct}%)</td><td>${h.doctorsCount}</td><td>${h.loggedAppointmentsCount}</td><td>${h.ambulanceTransfersCount}</td></tr>`).join("")}
            </tbody></table></div>
          </section>
        ` : (state.hospital.activeTab !== "overview" ? `<section class="predictai-panel">${renderModuleEvaluationsAndCharts(state.hospital.subModuleData)}</section>` : "")}
      </section>
    `;
  }

  // ====================================================================
  // 4. SYSTEM ADMINISTRATOR VIEW: PREDICTOR (6-MODULE PREDICTION CENTRE)
  // ====================================================================

  async function loadAdminData() {
    const client = api();
    if (!client || state.admin.loading) return;
    const mod = state.admin.activeModule;

    state.admin.loading = true;
    state.admin.error = "";
    refreshView();

    try {
      const user = client.getUser?.();
      const roleUpper = String(user?.role || "").toUpperCase();
      if (!client.getToken?.() || !user || !["ADMINISTRATOR", "GOVERNMENT"].includes(roleUpper)) {
        state.admin.moduleData = null;
        state.admin.monitoringData = null;
        state.admin.error = "System Administrator or Government Official authentication is required to query the 6-module Prediction Centre.";
        state.admin.loadedKey = `${mod}|anon`;
        return;
      }

      if (mod === "ingest") {
        const res = await client.getPredictAIDatasets();
        if (res.success) state.admin.sources = res.data?.sources || [];
        else state.admin.error = res.error || "Unable to load dataset provenance registry.";
      } else if (mod === "monitoring") {
        const res = await client.getPredictAdminMonitoring();
        if (res.success) state.admin.monitoringData = res.data;
        else state.admin.error = res.error || "Unable to load monitoring diagnostics.";
      } else {
        const res = await client.getPredictAdminModule(mod, {
          cityId: state.admin.cityFilter,
          category: mod === "disease" ? state.admin.categoryFilter : ""
        });
        if (res.success) state.admin.moduleData = res.data;
        else state.admin.error = res.error || "Access denied or module data unavailable.";
      }
      state.admin.loadedKey = `${mod}|${state.admin.cityFilter}|${state.admin.categoryFilter}`;
    } catch (err) {
      state.admin.error = err.message || "Failed to load Prediction Centre module.";
    } finally {
      state.admin.loading = false;
      refreshView();
    }
  }

  function renderModuleEvaluationsAndCharts(data) {
    if (!data) return "";
    if (data.module === "DISEASE") {
      const trends = data.trends || [];
      const nationalTrends = data.nationalTrends || [];
      const mon = data.monitoringSummary || {};
      const renderDiseaseCard = t => {
        const isNat = t.geographicScope === "NATIONAL";
        return `
          <article class="predictai-chart-card">
            <div class="predictai-rec-head">
              <div>
                <strong>${escapeHtml(t.diseaseName)} · ${escapeHtml(t.district)}, ${escapeHtml(t.state)}</strong>
                <div class="predictai-muted">${escapeHtml(t.category)} · Cadence: ${escapeHtml(t.cadence)} (${t.observationsCount} pts) · Latest: ${escapeHtml(t.latestPeriod || "N/A")}</div>
              </div>
              <div class="predictai-badge-row">
                <span class="predictai-tag ${isNat ? "is-public" : "is-historical"}">${escapeHtml(isNat ? "India National (Admin0)" : "Karnataka District")}</span>
                ${renderDataTag(t.dataTag)}
                ${t.forecastStatus === "EXPERIMENTAL_BELOW_BASELINE" ? `<span class="predictai-tag is-demo">Experimental (Below Baseline)</span>` : ""}
              </div>
            </div>
            ${core.buildSvgCurrentFutureChart({
              currentEstimate: t.currentNowcast,
              forecasts: t.forecastPoints,
              horizonLabel: t.futurePrediction?.defaultHorizonKey || (t.cadence === "annual" ? "2y" : "30d"),
              title: `${t.diseaseName} ${t.district}`,
              yUnit: isNat ? "Detections" : "Cases",
              scopeText: isNat ? "India National (Admin0)" : `${t.district}`
            })}
            <div class="predictai-muted" style="margin-top:6px;">
              Latest observed (${escapeHtml(t.latestPeriod)}): <strong>${escapeHtml(t.latestObservedCases)}</strong> · Nowcast: <strong>${t.currentNowcast?.reliable ? `~${escapeHtml(Math.round(t.currentNowcast.estimatedCurrentCases))} (${escapeHtml(t.currentNowcast.riskLevel)})` : escapeHtml(t.currentNowcast?.message || "Insufficient recent data")}</strong> · Winner Model: <strong>${escapeHtml(t.modelName)}</strong> (${escapeHtml(t.forecastStatus)})
              ${t.evaluation ? `<br>Walk-forward backtest vs ${escapeHtml(t.baselineModel)}: MAE=${t.evaluation.mae} (Baseline=${t.evaluation.baselineMae}), RMSE=${t.evaluation.rmse}${t.evaluation.wape !== null && t.evaluation.wape !== undefined ? `, WAPE=${t.evaluation.wape}%` : ""}${t.evaluation.mase !== null && t.evaluation.mase !== undefined ? `, MASE=${t.evaluation.mase}` : ""}${t.evaluation.calibrationCoverage !== null && t.evaluation.calibrationCoverage !== undefined ? `, 80% Cov=${Math.round(t.evaluation.calibrationCoverage * 100)}%` : ""}` : ""}
              ${t.evaluation?.calibrationSummary?.sharpnessAssessment ? `<br><span class="predictai-tag ${t.evaluation.calibrationSummary.sharpnessAssessment === "WELL_CALIBRATED_AND_SHARP" ? "is-calibrated" : t.evaluation.calibrationSummary.sharpnessAssessment === "WELL_CALIBRATED_BUT_WIDE" ? "is-wide" : "is-uncertain"}">${escapeHtml(t.evaluation.calibrationSummary.sharpnessAssessment)}</span>` : ""}
              ${t.evaluation?.calibrationSummary?.intervalWidthStats?.widthRelativeToMeanValuePct !== null ? `<span class="predictai-muted">Interval width: ±${escapeHtml(t.evaluation.calibrationSummary.intervalWidthStats.widthRelativeToMeanValuePct)}% of mean value</span>` : ""}
              ${t.evaluation?.calibrationSummary?.intervalNotGuarantee ? `<span class="predictai-muted">⚠ ${escapeHtml(t.evaluation.calibrationSummary.intervalNotGuarantee)}</span>` : ""}
            </div>
            ${t.limitations?.length ? `<p class="predictai-muted" style="margin-top:4px;">Limitations: ${escapeHtml(t.limitations.join(" "))}</p>` : ""}
          </article>
        `;
      };
      return `
        <div class="predictai-badge-row">
          ${renderDataTag("PUBLIC_DATA")}
          ${renderDataTag("FORECAST")}
          <span class="predictai-tag is-blocked">IHIP Live Feed: ${escapeHtml(data.liveSurveillanceStatus?.ihipLivePortal || "BLOCKED_EXTERNAL_ACCESS")}</span>
          <span class="predictai-muted">Discovered diseases: <strong>${escapeHtml(data.discoveredDiseasesCount || 0)}</strong> across categories: ${(data.discoveredCategories || []).map(c => escapeHtml(c)).join(", ") || "None"}</span>
        </div>
        ${mon.totalSeriesEvaluated !== undefined ? `<p class="predictai-muted">Regional Monitoring: ${mon.totalSeriesEvaluated} series (${mon.fullSeasonalModels} full seasonal, ${mon.limitedHistoryModels} limited history, ${mon.experimentalBelowBaselineModels || 0} experimental below baseline, ${mon.insufficientHistorySeries} insufficient) · Latest regional obs: ${escapeHtml(mon.latestObservationDate || "N/A")}${data.weatherOutlook?.historicalClimateSummary ? ` · Climate avg: ${escapeHtml(data.weatherOutlook.historicalClimateSummary.meanTempC ?? "N/A")}°C / ${escapeHtml(data.weatherOutlook.historicalClimateSummary.meanHumidityPct ?? "N/A")}% RH (${data.weatherOutlook.historicalClimateSummary.observedWeeks || 0} wks / ${data.weatherOutlook.historicalClimateSummary.observedMonths || 0} mos)` : ""}</p>` : ""}
        ${trends.length === 0 ? `<div class="predictai-state is-warning">No regional disease surveillance series matched your filters yet.</div>` : ""}
        <div class="predictai-section-grid">
          ${trends.slice(0, 6).map(renderDiseaseCard).join("")}
        </div>
        ${nationalTrends.length > 0 ? `
          <div style="margin-top:16px;">
            <div class="predictai-rec-head">
              <div>
                <h3 style="margin:0;">India National Surveillance Context (Admin0 · WHO FluNet Weekly)</h3>
                <p class="predictai-muted" style="margin:2px 0 8px;">Isolated strictly from Bengaluru/Mysuru district models; tracks India national weekly respiratory surveillance.</p>
              </div>
              <span class="predictai-tag is-public">${nationalTrends.length} national series</span>
            </div>
            <div class="predictai-section-grid">
              ${nationalTrends.slice(0, 4).map(renderDiseaseCard).join("")}
            </div>
          </div>
        ` : ""}
      `;
    }

    const live = data.liveSnapshot || [];
    const fcs = data.forecasts || [];
    const benches = data.nationalBenchmarks || [];
    return `
      <div class="predictai-badge-row">
        ${renderDataTag(data.liveDataStatus?.available ? "LIVE_DATA" : "BLOCKED_EXTERNAL_ACCESS")}
        ${data.hasForecastData ? renderDataTag("FORECAST") : ""}
        ${data.shortageAlerts?.map(a => `<span class="predictai-tag is-urgent">${escapeHtml(a.severity)}: ${escapeHtml(a.itemKey)}</span>`).join("") || ""}
      </div>
      ${data.clinicalSafetyPolicy ? `<div class="predictai-state is-warning">${escapeHtml(data.clinicalSafetyPolicy)}</div>` : ""}
      ${data.externalRegistryStatus ? `<div class="predictai-state is-warning">External Telemetry: ${escapeHtml(data.externalRegistryStatus.note)}</div>` : ""}

      <div class="predictai-section-grid">
        <div class="predictai-panel">
          <h3>Current Inventory / Capacity (${renderDataTag("LIVE_DATA")})</h3>
          ${live.length
            ? `<div class="predictai-table-wrap"><table class="predictai-table"><thead><tr><th>Entity / Item</th><th>City</th><th>Status / Metrics</th></tr></thead><tbody>
                ${live.slice(0, 12).map(row => `<tr><td><strong>${escapeHtml(row.hospitalName || row.bloodBankName || row.medicineName || row.itemKey || "Facility")}</strong><br><small>${escapeHtml(row.categoryCode || row.bloodGroup || row.providerName || row.hospitalType || "")}</small></td><td>${escapeHtml(row.cityId || "-")}</td><td>${escapeHtml(row.availableBeds !== undefined ? `${row.availableBeds}/${row.totalCapacity} free (${row.occupancyPct}%)` : (row.availableUnits !== undefined ? `${row.availableUnits} units (${row.status})` : (row.quantityDescription || `${row.registeredDoctors ?? 0} doctors / ${row.totalBeds ?? 0} beds`)))}</td></tr>`).join("")}
               </tbody></table></div>`
            : `<p class="predictai-muted">No live registry records found for the selected filter.</p>`}
        </div>
        <div class="predictai-panel">
          <h3>Historical Demand Forecasts (${renderDataTag("FORECAST")})</h3>
          ${fcs.length
            ? fcs.slice(0, 4).map(fc => `
                <article class="predictai-chart-card">
                  <strong>${escapeHtml(fc.itemKey)} · ${escapeHtml(fc.geography)}</strong> (${renderDataTag(fc.dataTag)})
                  ${core.buildSvgTrendChart({ historical: fc.historicalSeries, forecasts: fc.forecastPoints, title: fc.itemKey })}
                  <p class="predictai-muted">${escapeHtml(fc.forecastStatus)} · ${escapeHtml(fc.modelName)}${fc.evaluation ? ` · MAE=${fc.evaluation.mae} (Naive=${fc.evaluation.baselineMae})${fc.evaluation.wape !== null && fc.evaluation.wape !== undefined ? `, WAPE=${fc.evaluation.wape}%` : ""}${fc.evaluation.smape !== null && fc.evaluation.smape !== undefined ? `, sMAPE=${fc.evaluation.smape}%` : ""}` : ""}</p>
                </article>`).join("")
            : `<p class="predictai-muted">${escapeHtml(data.insufficientDataNotice || "No historical resource time-series ingested yet.")}</p>`}
          ${benches.length
            ? `<div><h4>Public Macro Benchmarks (${renderDataTag("PUBLIC_DATA")})</h4><p class="predictai-muted">${benches.map(b => `${b.year}: ${b.value} (${escapeHtml(b.itemKey)})`).join(" · ")}</p></div>`
            : ""}
        </div>
      </div>
    `;
  }

  function renderMonitoringPanel(mon) {
    if (!mon) return `<p class="predictai-muted">Loading model monitoring & data-quality indicators...</p>`;
    return `
      <section class="predictai-panel">
        <h3>Data Quality, Freshness & Model Monitoring</h3>
        <div class="predictai-badge-row">
          <span class="predictai-tag is-public">Engine: ${escapeHtml(mon.engine?.activeEngine || "builtin-nodejs-statistical")}</span>
          <span class="predictai-tag is-historical">Sources: ${escapeHtml(mon.totals?.datasetSources || 0)}</span>
          <span class="predictai-tag is-historical">Disease Obs: ${escapeHtml(mon.totals?.diseaseObservations || 0)}</span>
          <span class="predictai-tag is-historical">Weather Obs: ${escapeHtml(mon.totals?.weatherObservations || 0)}</span>
        </div>
        ${mon.qualityIssues?.length
          ? `<h4>Data Quality Alerts & Error Reports (${mon.qualityIssues.length})</h4>
             <div class="predictai-table-wrap"><table class="predictai-table"><thead><tr><th>Source</th><th>Module</th><th>Missing</th><th>Duplicates</th><th>Errors</th><th>Warnings</th></tr></thead><tbody>
               ${mon.qualityIssues.map(q => `<tr><td>${escapeHtml(q.title)}</td><td>${escapeHtml(q.module)}</td><td>${q.missingValues}</td><td>${q.duplicates}</td><td>${q.errorCount}</td><td>${escapeHtml((q.warnings || []).join("; "))}</td></tr>`).join("")}
             </tbody></table></div>`
          : `<p class="predictai-muted">Zero ingestion quality errors or missing-value warnings logged across persisted dataset sources.</p>`}
        <h4>Recent Dataset Freshness Ledger</h4>
        <div class="predictai-table-wrap"><table class="predictai-table"><thead><tr><th>Title</th><th>Module</th><th>Tag</th><th>Cadence</th><th>Rows</th><th>Ingested At</th></tr></thead><tbody>
          ${(mon.sources || []).map(s => `<tr><td><strong>${escapeHtml(s.title)}</strong></td><td>${escapeHtml(s.module)}</td><td>${renderDataTag(s.dataTag)}</td><td>${escapeHtml(s.cadence)}</td><td>${s.rowCount}</td><td>${escapeHtml(String(s.ingestedAt || "").slice(0, 19))}</td></tr>`).join("")}
        </tbody></table></div>
      </section>
    `;
  }

  function renderAdminWorkspace(role, options = {}) {
    state._lastRole = role;
    const mod = state.admin.activeModule;
    const targetKey = `${mod}|${state.admin.cityFilter}|${state.admin.categoryFilter}`;
    if (!options.skipFetchIfSame && state.admin.loadedKey !== targetKey && !state.admin.loading) {
      Promise.resolve().then(loadAdminData);
    }

    return `
      <section class="predictai-experience" data-predictai-view="admin" aria-label="Predictor">
        <header class="predictai-header-card">
          <div class="predictai-brand">
            <div class="predictai-logo" aria-hidden="true">P</div>
            <div class="predictai-copy">
              <strong>Predictor</strong>
              <small>CareSphere Administrative Prediction Centre · All 6 Independent Forecasting Modules</small>
            </div>
          </div>
          <div class="predictai-badge-row">
            <label style="font-size:12px;font-weight:600;color:var(--cs-ink-muted,#566981);">
              City Filter:
              <select data-predictai-action="admin-city" style="min-height:34px;padding:4px 8px;border:1px solid var(--cs-border,#E2E8F0);border-radius:8px;">
                <option value="bengaluru" ${state.admin.cityFilter === "bengaluru" ? "selected" : ""}>Bengaluru (Karnataka)</option>
                <option value="mysuru" ${state.admin.cityFilter === "mysuru" ? "selected" : ""}>Mysuru (Karnataka)</option>
                <option value="" ${state.admin.cityFilter === "" ? "selected" : ""}>All Regions / State-wide</option>
              </select>
            </label>
            <button class="button ghost small" type="button" data-predictai-action="refresh-admin">↻ Reload Module</button>
          </div>
        </header>

        <nav class="predictai-tabs" aria-label="Prediction Centre Modules">
          ${ADMIN_MODULES.map(m => `<button type="button" class="predictai-tab-btn ${mod === m.key ? "is-active" : ""}" data-predictai-module="${m.key}">${escapeHtml(m.label)}</button>`).join("")}
        </nav>

        ${state.admin.error ? `<div class="predictai-state is-error" role="alert">${escapeHtml(state.admin.error)}</div>` : ""}
        ${state.admin.statusMsg ? `<div class="predictai-state">${escapeHtml(state.admin.statusMsg)}</div>` : ""}
        ${state.admin.loading ? `<div class="predictai-state" role="status">Running chronological evaluation and assembling module report...</div>` : ""}

        ${mod === "ingest" ? `
          <section class="predictai-panel">
            <div class="predictai-rec-head">
              <div>
                <h3>Dataset Provenance Registry &amp; Validated CSV Ingestion</h3>
                <p class="predictai-muted">All ingested datasets require publisher provenance, license class, geographic coverage, institutional authorization, and strict column validation. Passing CSV syntax checks does not claim live external telemetry.</p>
              </div>
              <button class="button ghost small" type="button" data-predictai-action="download-ka-template">⬇ Karnataka IHIP / PRISM-H CSV Template</button>
            </div>
            <div class="predictai-state" style="margin-bottom:10px;">
              <strong>Karnataka District CSV Columns:</strong> <code>observation_date, reporting_frequency, state, district, disease, cases, deaths, population, source_reference</code> — strictly validates recognized Karnataka districts, whole-integer counts, single cadence, and non-duplicate rows.
            </div>
            <form class="predictai-form" data-predictai-form="admin-ingest">
              <div class="predictai-form-grid">
                <label>Module<select name="module"><option value="DISEASE">Disease Surveillance</option><option value="BED">Bed Availability</option><option value="BLOOD">Blood Demand</option><option value="MEDICINE">Medicine Demand</option><option value="HOSPITAL">Hospital Demand</option><option value="STAFF">Staff Requirement</option></select></label>
                <label>Data Tag<select name="dataTag"><option value="PUBLIC_DATA">PUBLIC_DATA</option><option value="HISTORICAL_DATA">HISTORICAL_DATA</option><option value="DEMONSTRATION_DATA">DEMONSTRATION_DATA</option></select></label>
                <label>Title<input name="title" required placeholder="e.g. Karnataka Weekly IDSP Extract"></label>
                <label>Publisher<input name="publisher" required placeholder="e.g. MoHFW / IDSP"></label>
                <label>Source URL<input name="sourceUrl" type="url" required placeholder="https://..."></label>
                <label>License<input name="licenseName" required placeholder="e.g. GODL-India / MIT / CC BY 4.0"></label>
                <label>Geographic Coverage<input name="geographicCoverage" required placeholder="e.g. Bengaluru Urban, Karnataka"></label>
                <label>Cadence<select name="cadence"><option value="monthly">monthly</option><option value="weekly">weekly</option><option value="daily">daily</option><option value="annual">annual</option></select></label>
                <label>Authorized Institution / Verification Ref *<input name="authorizedInstitution" required placeholder="e.g. Karnataka HFW / DSO / PRISM-H Ref"></label>
              </div>
              <label>CSV File (UTF-8)<input type="file" name="csvFile" accept=".csv,text/csv" required></label>
              <button class="button small" type="submit" style="margin-top:8px;">Validate &amp; Ingest Provenance Dataset</button>
            </form>
            ${state.admin.sources.length ? `
              <h4>Ingested Verified Datasets (${state.admin.sources.length})</h4>
              <div class="predictai-table-wrap"><table class="predictai-table"><thead><tr><th>Title</th><th>Module</th><th>Tag</th><th>Publisher & License</th><th>Rows</th></tr></thead><tbody>
                ${state.admin.sources.map(s => `<tr><td><strong>${escapeHtml(s.title)}</strong></td><td>${escapeHtml(s.module)}</td><td>${renderDataTag(s.dataTag)}</td><td>${escapeHtml(s.publisher)} (${escapeHtml(s.licenseName)})</td><td>${escapeHtml(s.rowCount)}</td></tr>`).join("")}
              </tbody></table></div>` : `<p class="predictai-muted">No ingested dataset records returned yet.</p>`}
          </section>
        ` : (mod === "monitoring" ? renderMonitoringPanel(state.admin.monitoringData) : `<section class="predictai-panel">${renderModuleEvaluationsAndCharts(state.admin.moduleData)}</section>`)}
      </section>
    `;
  }

  function renderAuthorized(role, options = {}) {
    const client = api();
    const authState = client?.getAuthState ? client.getAuthState() : null;
    if (authState?.roleError) {
      return `<section class="predictai-panel"><div class="predictai-state is-error" role="alert"><strong>Role Verification Required:</strong> ${escapeHtml(authState.roleError)}</div></section>`;
    }
    const r = String(role || "").toLowerCase();
    const activeViewRole = authState?.authenticated ? authState.viewRole : null;
    if (activeViewRole && ["doctor", "hospital", "admin", "government"].includes(r) && activeViewRole !== r) {
      if (!(activeViewRole === "admin" && r === "hospital") && !(activeViewRole === "government" && ["hospital", "admin"].includes(r))) {
        return `<section class="predictai-panel"><div class="predictai-state is-error" role="alert"><strong>Access Denied:</strong> Your authenticated role (${escapeHtml(authState.role)}) is not authorized for this Predictor workspace.</div></section>`;
      }
    }
    if (r === "patient") return renderPatientWorkspace(options);
    if (r === "doctor") return renderDoctorWorkspace(options);
    if (r === "hospital") return renderHospitalWorkspace(options);
    if (r === "admin" || r === "government") return renderAdminWorkspace(r, options);
    return `<section class="predictai-panel"><h2>Predictor Access Restricted</h2><p class="predictai-muted">Sign in with a verified CareSphere account to access Disease Predictor (Patient) or Predictor (Doctor, Hospital Member, System Administrator).</p></section>`;
  }

  function captureAssessmentDraft(form) {
    if (!form) return;
    const fd = new FormData(form);
    const d = state.patient.assessmentDraft || createDefaultAssessmentDraft();
    if (form.querySelector('[name="populationGroup"]')) {
      d.populationGroup = String(fd.get("populationGroup") || "");
    }
    if (form.querySelector('[name="ageYears"]')) {
      d.ageYears = String(fd.get("ageYears") || "");
    }
    if (form.querySelector('[name="ageMonths"]')) {
      d.ageMonths = String(fd.get("ageMonths") || "");
    }
    if (form.querySelector('[name="gender"]')) {
      d.gender = String(fd.get("gender") || "unspecified");
    }
    if (form.querySelector('[name="severity"]')) {
      d.severity = String(fd.get("severity") || "mild");
    }
    if (form.querySelector('[name="durationDays"]')) {
      d.durationDays = String(fd.get("durationDays") || "");
    }
    if (form.querySelector('[name="feverCelsius"]')) {
      d.feverCelsius = String(fd.get("feverCelsius") || "");
    }
    if (form.querySelector('[name="symptom"]')) d.symptoms = fd.getAll("symptom").map(String);
    if (form.querySelector('[name="medicalHistory"]')) d.medicalHistory = fd.getAll("medicalHistory").map(String);
    if (form.querySelector('[name="riskFactor"]')) d.riskFactors = fd.getAll("riskFactor").map(String);
    if (form.querySelector('[name="dangerSign"]')) d.dangerSigns = fd.getAll("dangerSign").map(String);
    state.patient.assessmentDraft = d;
    state.patient.assessmentPopulationGroup = d.populationGroup;
  }

  function updateChartTooltipFromEvent(event) {
    const tipTarget = event.target?.closest?.("[data-predictai-tooltip]");
    if (!tipTarget) return;
    const box = document.getElementById("predictaiChartTooltip");
    if (box) {
      box.textContent = tipTarget.getAttribute("data-predictai-tooltip") || box.textContent;
    }
  }

  // Delegated Listeners (strictly zero inline JS)
  document.addEventListener("mouseover", updateChartTooltipFromEvent);
  document.addEventListener("focusin", updateChartTooltipFromEvent);

  document.addEventListener("input", event => {
    const form = event.target?.closest?.('[data-predictai-form="disease-assessment"]');
    if (form) {
      captureAssessmentDraft(form);
    }
  });

  document.addEventListener("click", event => {
    const modBtn = event.target.closest("[data-predictai-module]");
    if (modBtn) {
      state.admin.activeModule = modBtn.getAttribute("data-predictai-module");
      state.admin.loadedKey = "";
      loadAdminData();
      return;
    }

    const analyticsTabBtn = event.target.closest("[data-predictai-analytics-tab]");
    if (analyticsTabBtn) {
      state.patient.analyticsTab = analyticsTabBtn.getAttribute("data-predictai-analytics-tab") || "trend";
      refreshView();
      return;
    }

    const horizonBtn = event.target.closest("[data-predictai-horizon]");
    if (horizonBtn && !horizonBtn.disabled) {
      state.patient.analyticsHorizon = horizonBtn.getAttribute("data-predictai-horizon") || "auto";
      refreshView();
      return;
    }

    const scopeBtn = event.target.closest("[data-predictai-scope]");
    if (scopeBtn) {
      const nextScope = scopeBtn.getAttribute("data-predictai-scope") === "national" ? "national" : "district";
      state.patient.analyticsScope = nextScope;
      state.patient.analyticsDisease = "ALL";
      state.patient.analyticsDistrict = "ALL";
      state.patient.analyticsHorizon = "auto";
      refreshView();
      return;
    }

    const hospTabBtn = event.target.closest("[data-predictai-hospital-tab]");
    if (hospTabBtn) {
      state.hospital.activeTab = hospTabBtn.getAttribute("data-predictai-hospital-tab");
      state.hospital.loadedKey = "";
      loadHospitalData();
      return;
    }

    const actionEl = event.target.closest("[data-predictai-action]");
    if (!actionEl) return;
    const action = actionEl.getAttribute("data-predictai-action");

    if (action === "download-ka-template") {
      const blob = new Blob([core.KARNATAKA_SURVEILLANCE_CSV_TEMPLATE || "observation_date,reporting_frequency,state,district,disease,cases,deaths,population,source_reference\n"], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "karnataka_district_surveillance_template.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 500);
      return;
    }

    if (action === "refresh-patient") {
      state.patient.loadedKey = "";
      loadPatientData(api()?.getUser?.()?.cityId || "bengaluru", document.documentElement.lang || "en");
    } else if (action === "refresh-doctor") {
      state.doctor.loadedKey = "";
      loadDoctorData();
    } else if (action === "refresh-hospital") {
      state.hospital.loadedKey = "";
      loadHospitalData();
    } else if (action === "refresh-admin") {
      state.admin.loadedKey = "";
      loadAdminData();
    } else if (action === "toggle-dependent-form") {
      state.patient.showDependentForm = !state.patient.showDependentForm;
      refreshView();
    } else if (action === "toggle-clinical-form") {
      state.patient.showClinicalForm = !state.patient.showClinicalForm;
      refreshView();
    } else if (action === "toggle-emergency-guide") {
      state.patient.showEmergencyGuide = !state.patient.showEmergencyGuide;
      refreshView();
    } else if (action === "pick-pop-group") {
      captureAssessmentDraft(actionEl.closest("form"));
      const val = actionEl.getAttribute("data-pop-value") || "";
      state.patient.assessmentDraft.populationGroup = val;
      state.patient.assessmentPopulationGroup = val;
      refreshView();
    } else if (action === "goto-assessment-step") {
      captureAssessmentDraft(actionEl.closest("form"));
      const nextStep = Math.max(1, Math.min(7, Number(actionEl.getAttribute("data-step")) || 1));
      state.patient.assessmentDraft.wizardStep = nextStep;
      refreshView();
    } else if (action === "assessment-prev") {
      captureAssessmentDraft(actionEl.closest("form"));
      const cur = Number(state.patient.assessmentDraft?.wizardStep || 1);
      state.patient.assessmentDraft.wizardStep = Math.max(1, cur - 1);
      refreshView();
    } else if (action === "assessment-next") {
      captureAssessmentDraft(actionEl.closest("form"));
      const cur = Number(state.patient.assessmentDraft?.wizardStep || 1);
      state.patient.assessmentDraft.wizardStep = Math.min(7, cur + 1);
      refreshView();
    }
  });

  document.addEventListener("change", async event => {
    const el = event.target;
    const assessForm = el?.closest?.('[data-predictai-form="disease-assessment"]');
    if (assessForm) {
      captureAssessmentDraft(assessForm);
      if (el.type === "checkbox") {
        el.closest(".predictai-pill-chip")?.classList.toggle("is-checked", Boolean(el.checked));
      }
    }

    const action = el.getAttribute?.("data-predictai-action");
    if (!action) return;

    if (action === "select-dependent") {
      state.patient.selectedDependentId = el.value;
      state.patient.assessmentResult = null;
      state.patient.loadedKey = "";
      loadPatientData(api()?.getUser?.()?.cityId || "bengaluru", document.documentElement.lang || "en");
    } else if (action === "assessment-pop-group") {
      state.patient.assessmentDraft.populationGroup = el.value || "";
      state.patient.assessmentPopulationGroup = el.value || "";
      refreshView();
    } else if (action === "analytics-disease") {
      state.patient.analyticsDisease = el.value || "ALL";
      refreshView();
    } else if (action === "analytics-district") {
      state.patient.analyticsDistrict = el.value || "ALL";
      refreshView();
    } else if (action === "analytics-range") {
      state.patient.analyticsDateRange = el.value || "all";
      refreshView();
    } else if (action === "analytics-series") {
      state.patient.analyticsSeriesView = el.value || "both";
      refreshView();
    } else if (action === "analytics-horizon") {
      state.patient.analyticsHorizon = el.value || "auto";
      refreshView();
    } else if (action === "toggle-vault-consent") {
      const res = await api()?.updatePredictConsent({ scope: "VAULT_PERSONALISATION", granted: Boolean(el.checked) });
      state.patient.statusMsg = res?.success ? (el.checked ? "Health Vault personalisation consent granted." : "Health Vault personalisation consent revoked.") : (res?.error || "Consent update failed.");
      state.patient.loadedKey = "";
      loadPatientData(api()?.getUser?.()?.cityId || "bengaluru", document.documentElement.lang || "en");
    } else if (action === "doctor-select-patient") {
      state.doctor.selectedPatientId = el.value;
      state.doctor.loadedKey = "";
      loadDoctorData({ patientId: el.value });
    } else if (action === "admin-city") {
      state.admin.cityFilter = el.value;
      state.admin.loadedKey = "";
      loadAdminData();
    }
  });

  document.addEventListener("submit", async event => {
    const form = event.target;
    const kind = form?.getAttribute?.("data-predictai-form");
    if (!kind) return;
    event.preventDefault();
    const client = api();
    if (!client) return;

    const fd = new FormData(form);
    if (kind === "doctor-pass") {
      const code = String(fd.get("accessPassCode") || "").trim();
      if (!code) return;
      state.doctor.loadedKey = "";
      await loadDoctorData({ accessPassCode: code });
    } else if (kind === "add-dependent") {
      const res = await client.createPredictDependent({
        displayName: fd.get("displayName"),
        dateOfBirth: fd.get("dateOfBirth"),
        gender: fd.get("gender"),
        relationship: fd.get("relationship"),
        gestationalWeeks: fd.get("gestationalWeeks") || null,
        birthWeightGrams: fd.get("birthWeightGrams") || null,
        feedingMode: fd.get("feedingMode") || null,
        allergies: fd.get("allergies") || null,
        chronicConditions: fd.get("chronicConditions") || null,
        neonatalNotes: fd.get("neonatalNotes") || null,
        guardianConsentGiven: fd.get("guardianConsentGiven") === "on"
      });
      if (res.success && res.data?.dependent?.id) {
        state.patient.selectedDependentId = res.data.dependent.id;
        state.patient.showDependentForm = false;
        state.patient.statusMsg = "Paediatric dependent profile registered under guardian consent.";
        state.patient.loadedKey = "";
        loadPatientData(client.getUser?.()?.cityId || "bengaluru", document.documentElement.lang || "en");
      } else {
        state.patient.error = res.error || "Unable to register child profile.";
        refreshView();
      }
    } else if (kind === "clinical-context") {
      const res = await client.updatePredictClinicalContext({
        hasPriorCancerHistory: fd.get("hasPriorCancerHistory") === "on",
        inActiveCancerTreatment: fd.get("inActiveCancerTreatment") === "on",
        documentedImmunosuppression: fd.get("documentedImmunosuppression") === "on",
        isPregnant: fd.get("isPregnant") === "on"
      });
      state.patient.statusMsg = res.success ? "Clinical context updated safely." : (res.error || "Update failed.");
      state.patient.showClinicalForm = false;
      state.patient.loadedKey = "";
      loadPatientData(client.getUser?.()?.cityId || "bengaluru", document.documentElement.lang || "en");
    } else if (kind === "growth") {
      if (!state.patient.selectedDependentId) return;
      const res = await client.addPredictPediatricGrowth({
        dependentId: state.patient.selectedDependentId,
        weightKg: fd.get("weightKg") || null,
        heightCm: fd.get("heightCm") || null
      });
      state.patient.statusMsg = res.success ? "Growth measurement evaluated against WHO standards." : (res.error || "Failed to save measurement.");
      state.patient.loadedKey = "";
      loadPatientData(client.getUser?.()?.cityId || "bengaluru", document.documentElement.lang || "en");
    } else if (kind === "disease-assessment") {
      captureAssessmentDraft(form);
      const rawAgeY = fd.get("ageYears");
      const rawAgeM = fd.get("ageMonths");
      const rawTemp = fd.get("feverCelsius");
      const rawDur = fd.get("durationDays");

      if (rawAgeY && (!Number.isFinite(Number(rawAgeY)) || Number(rawAgeY) < 0 || Number(rawAgeY) > 120)) {
        state.patient.error = "Please enter an age between 0 and 120 years.";
        refreshView();
        return;
      }
      if (rawAgeM && (!Number.isFinite(Number(rawAgeM)) || Number(rawAgeM) < 0 || Number(rawAgeM) > 216)) {
        state.patient.error = "Please enter baby/child age between 0 and 216 months.";
        refreshView();
        return;
      }
      if (rawTemp && (!Number.isFinite(Number(rawTemp)) || Number(rawTemp) < 30 || Number(rawTemp) > 45)) {
        state.patient.error = "Please enter a body temperature between 30.0°C and 45.0°C.";
        refreshView();
        return;
      }
      if (rawDur && (!Number.isInteger(Number(rawDur)) || Number(rawDur) < 0 || Number(rawDur) > 365)) {
        state.patient.error = "Please enter days unwell as a whole number between 0 and 365.";
        refreshView();
        return;
      }

      state.patient.assessing = true;
      state.patient.error = "";
      refreshView();
      try {
        const res = await client.assessPredictDiseaseRisk({
          dependentId: state.patient.selectedDependentId || null,
          populationGroup: fd.get("populationGroup") || null,
          ageYears: rawAgeY || null,
          ageMonths: rawAgeM || null,
          gender: fd.get("gender") || "unspecified",
          severity: fd.get("severity") || "mild",
          durationDays: rawDur || null,
          feverCelsius: rawTemp || null,
          symptoms: fd.getAll("symptom"),
          medicalHistory: fd.getAll("medicalHistory"),
          riskFactors: fd.getAll("riskFactor"),
          dangerSigns: fd.getAll("dangerSign")
        });
        if (res.success && res.data?.assessment) {
          state.patient.assessmentResult = res.data.assessment;
          state.patient.lastEscalation = res.data.assessment.urgentEscalations || null;
          state.patient.error = "";
          state.patient.statusMsg = "Your health check is ready below.";
        } else {
          state.patient.error = res.error || "Could not finish your health check. Please check your entries.";
        }
      } finally {
        state.patient.assessing = false;
        refreshView();
      }
    } else if (kind === "symptom-check") {
      const res = await client.submitPredictSymptomCheck({
        dependentId: state.patient.selectedDependentId || null,
        feverCelsius: fd.get("feverCelsius") || null,
        durationDays: fd.get("durationDays") || null,
        symptoms: fd.getAll("symptom"),
        dangerSigns: fd.getAll("dangerSign")
      });
      if (res.success) {
        state.patient.lastEscalation = res.data?.escalation || null;
        state.patient.statusMsg = "Symptoms evaluated against clinical safety rules.";
        state.patient.loadedKey = "";
        loadPatientData(client.getUser?.()?.cityId || "bengaluru", document.documentElement.lang || "en");
      } else {
        state.patient.error = res.error || "Symptom check failed.";
        refreshView();
      }
    } else if (kind === "admin-ingest") {
      const fileInput = form.querySelector('input[type="file"]');
      const file = fileInput?.files?.[0];
      if (!file) return;
      const csvText = await file.text();
      const mod = String(fd.get("module"));
      const provenance = {
        module: mod,
        dataTag: fd.get("dataTag"),
        title: fd.get("title"),
        publisher: fd.get("publisher"),
        sourceUrl: fd.get("sourceUrl"),
        licenseName: fd.get("licenseName"),
        geographicCoverage: fd.get("geographicCoverage"),
        cadence: fd.get("cadence"),
        authorizedInstitution: fd.get("authorizedInstitution")
      };
      if (mod === "DISEASE" && /observation_date|source_reference|reporting_frequency/i.test(csvText.split(/\r?\n/, 1)[0] || "")) {
        provenance.templateMode = "karnataka_surveillance";
        const preCheck = core.validateKarnatakaSurveillanceCsv(csvText, provenance);
        if (preCheck.errors && preCheck.errors.length > 0) {
          state.admin.statusMsg = "";
          state.admin.error = preCheck.errors.slice(0, 4).join(" | ");
          refreshView();
          return;
        }
      }
      const res = await client.ingestPredictDataset({
        moduleType: mod,
        csvText,
        provenance
      });
      state.admin.statusMsg = res.success
        ? (res.data?.idempotentSkipped ? "Dataset already matches existing verified checksum (0 duplicates added)." : `Ingested ${res.data?.inserted ?? 0} validated observation(s).`)
        : "";
      state.admin.error = res.success ? "" : (res.error || "Dataset ingestion rejected.");
      state.admin.loadedKey = "";
      loadAdminData();
    }
  });

  root.CareSpherePredictAI = {
    render: renderAuthorized,
    renderPatientWorkspace,
    renderDoctorWorkspace,
    renderHospitalWorkspace,
    renderAdminWorkspace,
    resetSessionState
  };
})(typeof window === "undefined" ? globalThis : window);
