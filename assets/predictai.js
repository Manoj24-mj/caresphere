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
      analyticsDateRange: "all",
      analyticsDistrict: "ALL",
      analyticsDisease: "ALL",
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
      analyticsDateRange: "all",
      analyticsDistrict: "ALL",
      analyticsDisease: "ALL",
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

  function renderEscalationBanner(escalation) {
    if (!escalation || !Array.isArray(escalation.alerts) || escalation.alerts.length === 0) return "";
    return escalation.alerts.map(a => `
      <div class="predictai-emergency-banner" role="alert">
        <div class="predictai-badge-row">
          <span class="predictai-tag is-urgent">${escapeHtml(a.severity)}</span>
          <strong>${escapeHtml(a.title)}</strong>
        </div>
        <p style="margin:0;">${escapeHtml(a.summary)}</p>
        <p style="margin:0;"><strong>Recommended Action:</strong> ${escapeHtml(a.action)}</p>
        <small>Rule Basis: ${escapeHtml(a.source || "CareSphere Clinical Safety")}</small>
      </div>
    `).join("");
  }

  function renderRecommendationCard(card, idx = 0) {
    const priorityCls = card.priority === "HIGH" ? "is-urgent" : (card.priority === "MEDIUM" ? "is-demo" : "is-public");
    return `
      <details class="predictai-accordion predictai-animate-in" ${idx === 0 ? "open" : ""}>
        <summary class="predictai-accordion-summary">
          <div class="predictai-accordion-title">
            <strong>${escapeHtml(card.concern)}</strong>
            <span class="predictai-muted">${escapeHtml(card.whyRelevantToYou)}</span>
          </div>
          <div class="predictai-badge-row">
            <span class="predictai-tag ${priorityCls}">${escapeHtml(card.priority)}</span>
            <span class="predictai-chevron" aria-hidden="true">▾</span>
          </div>
        </summary>
        <div class="predictai-accordion-body">
          <div class="predictai-rec-grid">
            <div class="predictai-rec-box">
              <strong>Personal Factors Considered</strong>
              <ul>${(card.personalFactorsConsidered || []).map(x => `<li>${escapeHtml(x)}</li>`).join("")}</ul>
            </div>
            <div class="predictai-rec-box">
              <strong>Seasonal &amp; Geographic Context</strong>
              <ul>${(card.seasonalGeoFactors || []).map(x => `<li>${escapeHtml(x)}</li>`).join("")}</ul>
            </div>
            <div class="predictai-rec-box">
              <strong>Preventive Precautions</strong>
              <ul>${(card.precautions || []).map(x => `<li>${escapeHtml(x)}</li>`).join("")}</ul>
            </div>
            <div class="predictai-rec-box">
              <strong>Warning Signs &amp; Doctor Follow-Up</strong>
              <ul>${(card.warningSigns || []).map(x => `<li>${escapeHtml(x)}</li>`).join("")}</ul>
              <p style="margin:6px 0 0;"><strong>When to consult:</strong> ${escapeHtml(card.whenToContactDoctor)}</p>
            </div>
          </div>
          <div class="predictai-muted" style="margin-top:8px;">
            <strong>Source:</strong> ${escapeHtml(card.dataSource)} · <strong>Freshness:</strong> ${escapeHtml(card.dataFreshness)} · <strong>Limitations:</strong> ${escapeHtml((card.limitations || []).join(" "))}
          </div>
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

  function renderDiseaseAssessmentResults(assessment) {
    if (!assessment) return "";
    const risks = assessment.possibleDiseaseRisks || [];
    const pop = assessment.populationGroup || {};
    const trans = assessment.modelTransparency || {};
    const overall = String(assessment.overallRiskCategory || "LOW");
    const riskBadgeClass = overall === "URGENT_EMERGENCY" || overall === "ELEVATED"
      ? "is-urgent"
      : (overall === "MODERATE" ? "is-demo" : "is-live");
    const meterPct = overall === "URGENT_EMERGENCY" ? 96 : overall === "ELEVATED" ? 74 : overall === "MODERATE" ? 48 : 22;

    return `
      <section class="predictai-panel predictai-assessment-results predictai-animate-in" aria-label="Disease Risk Assessment Results">
        <div class="predictai-rec-head">
          <div>
            <h3>Disease Predictor Risk Summary</h3>
            <p class="predictai-muted">Population Group: <strong>${escapeHtml(pop.label || "General")}</strong> (${escapeHtml(pop.ageText || "Age optional")})${assessment.asymptomaticMode ? " · Asymptomatic Preventive Guidance Mode" : ""}</p>
          </div>
          <span class="predictai-tag ${riskBadgeClass}">Overall Risk: ${escapeHtml(overall.replace(/_/g, " "))}</span>
        </div>

        <div class="predictai-risk-meter" role="img" aria-label="Qualitative risk tier indicator: ${escapeHtml(overall.replace(/_/g, " "))}">
          <div class="predictai-risk-meter-labels">
            <span>Low</span><span>Moderate</span><span>Elevated</span><span>Urgent Emergency</span>
          </div>
          <div class="predictai-risk-track">
            <div class="predictai-risk-fill ${riskBadgeClass}" style="width:${meterPct}%;"></div>
          </div>
        </div>

        ${pop.guidanceNote ? `<p class="predictai-muted" style="margin:0;">${escapeHtml(pop.guidanceNote)}</p>` : ""}

        ${assessment.contributingFactorsSummary?.length ? `
          <div class="predictai-rec-box">
            <strong>Contributing Factors Considered</strong>
            <div class="predictai-chip-summary">${assessment.contributingFactorsSummary.map(item => `<span class="predictai-factor-chip">${escapeHtml(item)}</span>`).join("")}</div>
          </div>
        ` : ""}

        <div class="predictai-section-grid">
          ${risks.map(risk => {
            const cardBadge = risk.riskCategory === "URGENT" || risk.riskCategory === "ELEVATED"
              ? "is-urgent"
              : (risk.riskCategory === "MODERATE" ? "is-demo" : "is-public");
            return `
              <article class="predictai-rec-card predictai-animate-in">
                <div class="predictai-rec-head">
                  <strong>${escapeHtml(risk.name)}</strong>
                  <span class="predictai-tag ${cardBadge}">${escapeHtml(risk.riskCategory)} RISK</span>
                </div>
                <p class="predictai-muted" style="margin:0;">${escapeHtml(risk.summary)}</p>
                <p class="predictai-muted" style="margin:0;"><strong>Statistical Probability:</strong> ${risk.estimatedProbability !== null && risk.estimatedProbability !== undefined ? `${escapeHtml(risk.estimatedProbability)}%` : "Omitted (qualitative decision-support category only — not a statistical % or diagnosis)"}</p>
                <div class="predictai-rec-box">
                  <strong>Influencing Symptoms, History &amp; Regional Context</strong>
                  <ul>
                    ${(risk.contributingSymptoms || []).map(s => `<li>Symptom: ${escapeHtml(s)}</li>`).join("")}
                    ${(risk.contributingRiskFactors || []).map(f => `<li>Factor: ${escapeHtml(f)}</li>`).join("")}
                    ${(risk.regionalSeasonalSignals || []).map(r => `<li>Seasonal / Regional: ${escapeHtml(r)}</li>`).join("")}
                  </ul>
                </div>
                <div class="predictai-rec-box">
                  <strong>Recommended Preventive Measures</strong>
                  <ul>${(risk.recommendedPrecautions || []).map(p => `<li>${escapeHtml(p)}</li>`).join("")}</ul>
                </div>
                <div class="predictai-rec-box">
                  <strong>Doctor Consultation &amp; Emergency Signs</strong>
                  <p style="margin:0 0 6px;">${escapeHtml(risk.whenToConsultDoctor)}</p>
                  <ul>${(risk.emergencyWarningSigns || []).map(w => `<li>${escapeHtml(w)}</li>`).join("")}</ul>
                </div>
              </article>
            `;
          }).join("")}
        </div>

        <div class="predictai-rec-box">
          <strong>Data Sources, Statistical Limitations &amp; Disclaimer</strong>
          <p class="predictai-muted" style="margin:0 0 4px;">${escapeHtml(trans.probabilityNote || "")}</p>
          <ul>${(trans.limitations || []).map(lim => `<li>${escapeHtml(lim)}</li>`).join("")}</ul>
          <p style="margin:6px 0 0;"><strong>Medical Disclaimer:</strong> ${escapeHtml(assessment.disclaimer || "Risk estimation only — not a medical diagnosis.")}</p>
        </div>
      </section>
    `;
  }

  function renderPatientOverviewCards({ summary, outlook, trends, isAuthPatient, vaultConsentChecked }) {
    const assessment = state.patient.assessmentResult;
    const latestRisk = assessment?.overallRiskCategory
      ? String(assessment.overallRiskCategory).replace(/_/g, " ")
      : "Not assessed today";
    const riskTagCls = !assessment
      ? "is-public"
      : (assessment.overallRiskCategory === "URGENT_EMERGENCY" || assessment.overallRiskCategory === "ELEVATED"
        ? "is-urgent"
        : (assessment.overallRiskCategory === "MODERATE" ? "is-demo" : "is-live"));

    const matchingDistrictTrends = trends.length
      ? trends
      : (outlook?.regionalDiseases || []);
    const primaryTrend = matchingDistrictTrends[0] || null;
    const citySum = matchingDistrictTrends.reduce((sum, t) => sum + (Number(t.latestObservedCases ?? t.latestCases) || 0), 0);

    const histClimate = outlook?.weatherSummary?.historicalClimateContext;
    const recCount = summary?.recommendations?.length || 0;

    return `
      <div class="predictai-overview-grid" aria-label="AI Disease Intelligence Overview">
        <article class="predictai-kpi-card predictai-animate-in">
          <div class="predictai-kpi-top">
            <span class="predictai-kpi-icon" aria-hidden="true">🩺</span>
            <span class="predictai-tag ${riskTagCls}">${escapeHtml(latestRisk)}</span>
          </div>
          <h4>Personal Assessment Status</h4>
          <strong>${escapeHtml(assessment ? (assessment.asymptomaticMode ? "Preventive Guidance Active" : `${assessment.possibleDiseaseRisks?.length || 0} Risk Insight(s)`) : "Ready for 7-Step Check")}</strong>
          <small>${isAuthPatient ? (vaultConsentChecked ? "Health Vault context enabled" : "Consent-gated Vault currently off") : "Sign in to link Vault & dependents"}</small>
        </article>

        <article class="predictai-kpi-card predictai-animate-in">
          <div class="predictai-kpi-top">
            <span class="predictai-kpi-icon" aria-hidden="true">📍</span>
            ${renderDataTag(primaryTrend?.dataTag || "PUBLIC_DATA")}
          </div>
          <h4>Regional Disease Activity</h4>
          <strong>${primaryTrend ? `${escapeHtml(citySum)} cases (${escapeHtml(primaryTrend.latestPeriod)})` : "Pending Surveillance"}</strong>
          <small>${primaryTrend ? `${escapeHtml(outlook?.city?.name || "Bengaluru")}: ${matchingDistrictTrends.length} tracked series` : "No regional series ingested yet"}</small>
        </article>

        <article class="predictai-kpi-card predictai-animate-in">
          <div class="predictai-kpi-top">
            <span class="predictai-kpi-icon" aria-hidden="true">🌦️</span>
            <span class="predictai-tag is-forecast">SEASONAL OUTLOOK</span>
          </div>
          <h4>Current Seasonal Awareness</h4>
          <strong>${escapeHtml(outlook?.season?.label || "Regional Season")}</strong>
          <small>${histClimate ? `Climate avg ${escapeHtml(histClimate.meanTempC ?? "N/A")}°C · RH ${escapeHtml(histClimate.meanHumidityPct ?? "N/A")}%` : escapeHtml(outlook?.season?.summary || "Weather telemetry loading")}</small>
        </article>

        <article class="predictai-kpi-card predictai-animate-in">
          <div class="predictai-kpi-top">
            <span class="predictai-kpi-icon" aria-hidden="true">🛡️</span>
            <span class="predictai-tag is-live">${recCount} GUIDANCE CARDS</span>
          </div>
          <h4>Preventive Health Status</h4>
          <strong>${escapeHtml(summary?.profileType === "PAEDIATRIC_DEPENDENT" ? "Paediatric & IMCI Guard" : (summary ? "Active Prevention Plan" : "Public Seasonal Track"))}</strong>
          <small>${summary?.urgentEscalations?.hasImmediateEmergency ? "Urgent clinical flag active!" : "Age & seasonal safety rules active"}</small>
        </article>
      </div>
    `;
  }

  function renderGuidedAssessmentWizard() {
    const d = state.patient.assessmentDraft || createDefaultAssessmentDraft();
    const step = Math.min(7, Math.max(1, Number(d.wizardStep) || 1));
    const stepTitles = [
      "Population Group",
      "Age & Gender Context",
      "Interactive Symptoms",
      "Duration & Severity",
      "Temperature & Warning Signs",
      "Medical History & Risk Factors",
      "Review & Submit"
    ];
    const progressPct = Math.round((step / 7) * 100);
    const hasSymptom = code => (d.symptoms || []).includes(code);
    const hasCond = code => (d.medicalHistory || []).includes(code);
    const hasRisk = code => (d.riskFactors || []).includes(code);
    const hasDanger = code => (d.dangerSigns || []).includes(code);

    const chipBox = (name, value, label, checked) =>
      `<label class="predictai-pill-chip ${checked ? "is-checked" : ""}"><input type="checkbox" name="${name}" value="${escapeHtml(value)}" ${checked ? "checked" : ""}><span>${escapeHtml(label)}</span></label>`;

    return `
      <section class="predictai-panel predictai-animate-in" aria-label="Guided 7-Step Disease Assessment">
        <div class="predictai-rec-head">
          <div>
            <h3>Guided Disease Risk &amp; Preventive Assessment</h3>
            <p class="predictai-muted">Step ${step} of 7 · <strong>${escapeHtml(stepTitles[step - 1])}</strong></p>
          </div>
          <span class="predictai-tag is-public">Explainable Decision Support</span>
        </div>

        <div class="predictai-stepper-bar" role="progressbar" aria-valuemin="1" aria-valuemax="7" aria-valuenow="${step}" aria-label="Assessment progress">
          <div class="predictai-stepper-fill" style="width:${progressPct}%;"></div>
        </div>
        <div class="predictai-step-pills" role="tablist" aria-label="Assessment Steps">
          ${stepTitles.map((t, idx) => `<button type="button" class="predictai-step-pill ${step === idx + 1 ? "is-active" : (idx + 1 < step ? "is-complete" : "")}" data-predictai-action="goto-assessment-step" data-step="${idx + 1}">${idx + 1}. ${escapeHtml(t.split(" ")[0])}</button>`).join("")}
        </div>

        <form class="predictai-form" data-predictai-form="disease-assessment" novalidate>
          <fieldset class="predictai-wizard-pane" data-step-pane="1" ${step === 1 ? "" : "hidden"}>
            <legend class="predictai-fieldset-label">Step 1: Select Population Group</legend>
            <div class="predictai-pop-grid">
              ${[
                ["infant", "👶", "Infant / Baby", "0–24 months (IMCI age-adjusted safety)"],
                ["child", "🧒", "Child / Adolescent", "2–17 years (growth & immunization aware)"],
                ["adult", "🧑", "Adult", "18–59 years (symptom & chronic awareness)"],
                ["elderly", "🧓", "Elderly", "60+ years (muted fever & hydration vigilance)"]
              ].map(([val, icon, title, sub]) => `
                <button type="button" class="predictai-pop-card ${d.populationGroup === val ? "is-selected" : ""}" data-predictai-action="pick-pop-group" data-pop-value="${val}">
                  <span class="predictai-pop-icon" aria-hidden="true">${icon}</span>
                  <strong>${escapeHtml(title)}</strong>
                  <small>${escapeHtml(sub)}</small>
                </button>
              `).join("")}
            </div>
            <label style="margin-top:8px;">Or select / auto-detect population group:
              <select name="populationGroup" data-predictai-action="assessment-pop-group">
                <option value="" ${!d.populationGroup ? "selected" : ""}>Auto from active CareSphere profile / age</option>
                <option value="infant" ${d.populationGroup === "infant" ? "selected" : ""}>Infant / Baby (0–24 months)</option>
                <option value="child" ${d.populationGroup === "child" ? "selected" : ""}>Child / Adolescent (2–17 years)</option>
                <option value="adult" ${d.populationGroup === "adult" ? "selected" : ""}>Adult (18–59 years)</option>
                <option value="elderly" ${d.populationGroup === "elderly" ? "selected" : ""}>Elderly / Older Adult (60+ years)</option>
              </select>
            </label>
          </fieldset>

          <fieldset class="predictai-wizard-pane" data-step-pane="2" ${step === 2 ? "" : "hidden"}>
            <legend class="predictai-fieldset-label">Step 2: Age &amp; Clinically Relevant Gender</legend>
            <div class="predictai-form-grid">
              ${d.populationGroup === "infant"
                ? `<label>Infant Age (months, 0–24)<input name="ageMonths" type="number" min="0" max="24" step="1" placeholder="e.g. 6" value="${escapeHtml(d.ageMonths)}"></label>`
                : `<label>Age (years, 0–120, optional)<input name="ageYears" type="number" min="0" max="120" step="1" placeholder="e.g. 34" value="${escapeHtml(d.ageYears)}"></label>`}
              <label>Gender (where clinically relevant)
                <select name="gender">
                  <option value="unspecified" ${d.gender === "unspecified" ? "selected" : ""}>Prefer not to specify</option>
                  <option value="female" ${d.gender === "female" ? "selected" : ""}>Female</option>
                  <option value="male" ${d.gender === "male" ? "selected" : ""}>Male</option>
                  <option value="other" ${d.gender === "other" ? "selected" : ""}>Other</option>
                </select>
              </label>
            </div>
          </fieldset>

          <fieldset class="predictai-wizard-pane" data-step-pane="3" ${step === 3 ? "" : "hidden"}>
            <legend class="predictai-fieldset-label">Step 3: Select Current Symptoms (leave blank for Asymptomatic Preventive Check)</legend>
            <div class="predictai-assessment-fieldset">
              <strong class="predictai-fieldset-label">Febrile &amp; Vector-Associated</strong>
              <div class="predictai-badge-row">
                ${chipBox("symptom", "FEVER", "Fever", hasSymptom("FEVER"))}
                ${chipBox("symptom", "CHILLS", "Chills / Rigors", hasSymptom("CHILLS"))}
                ${chipBox("symptom", "BODY_ACHE_JOINT", "Body / Joint Pain", hasSymptom("BODY_ACHE_JOINT"))}
                ${chipBox("symptom", "RETRO_ORBITAL_HEADACHE", "Headache / Eye Pain", hasSymptom("RETRO_ORBITAL_HEADACHE"))}
                ${chipBox("symptom", "RASH", "Skin Rash", hasSymptom("RASH"))}
              </div>
              <strong class="predictai-fieldset-label" style="margin-top:6px;">Respiratory &amp; Airway</strong>
              <div class="predictai-badge-row">
                ${chipBox("symptom", "COUGH_COLD", "Cough / Cold", hasSymptom("COUGH_COLD"))}
                ${chipBox("symptom", "SORE_THROAT", "Sore Throat", hasSymptom("SORE_THROAT"))}
                ${chipBox("symptom", "WHEEZE_BREATHLESSNESS", "Wheezing / Breathlessness", hasSymptom("WHEEZE_BREATHLESSNESS"))}
              </div>
              <strong class="predictai-fieldset-label" style="margin-top:6px;">Digestive, Urinary &amp; Constitutional</strong>
              <div class="predictai-badge-row">
                ${chipBox("symptom", "VOMITING_DIARRHOEA", "Vomiting / Diarrhoea", hasSymptom("VOMITING_DIARRHOEA"))}
                ${chipBox("symptom", "ABDOMINAL_PAIN", "Abdominal Pain", hasSymptom("ABDOMINAL_PAIN"))}
                ${chipBox("symptom", "BURNING_URINATION", "Burning Urination", hasSymptom("BURNING_URINATION"))}
                ${chipBox("symptom", "FATIGUE_WEAKNESS", "Fatigue / Dizziness", hasSymptom("FATIGUE_WEAKNESS"))}
              </div>
            </div>
          </fieldset>

          <fieldset class="predictai-wizard-pane" data-step-pane="4" ${step === 4 ? "" : "hidden"}>
            <legend class="predictai-fieldset-label">Step 4: Symptom Duration &amp; Severity</legend>
            <div class="predictai-form-grid">
              <label>Duration (days, 0–365, optional)<input name="durationDays" type="number" min="0" max="365" placeholder="e.g. 2" value="${escapeHtml(d.durationDays)}"></label>
              <label>Symptom Severity
                <select name="severity">
                  <option value="mild" ${d.severity === "mild" ? "selected" : ""}>Mild — able to hydrate &amp; rest comfortably</option>
                  <option value="moderate" ${d.severity === "moderate" ? "selected" : ""}>Moderate — interfering with normal daily activity</option>
                  <option value="severe" ${d.severity === "severe" ? "selected" : ""}>Severe — persistent distress or high fever</option>
                </select>
              </label>
            </div>
          </fieldset>

          <fieldset class="predictai-wizard-pane" data-step-pane="5" ${step === 5 ? "" : "hidden"}>
            <legend class="predictai-fieldset-label">Step 5: Body Temperature &amp; Emergency Warning Signs</legend>
            <div class="predictai-form-grid">
              <label>Body Temperature (°C, 30.0–45.0, optional)<input name="feverCelsius" type="number" step="0.1" min="30" max="45" placeholder="e.g. 38.2" value="${escapeHtml(d.feverCelsius)}"></label>
            </div>
            <div class="predictai-assessment-fieldset">
              <strong class="predictai-fieldset-label">IMCI Paediatric &amp; Adult Urgent Danger Signs (Check immediately if present)</strong>
              <div class="predictai-badge-row">
                ${chipBox("dangerSign", "UNABLE_TO_DRINK_OR_BREASTFEED", "Unable to drink / breastfeed", hasDanger("UNABLE_TO_DRINK_OR_BREASTFEED"))}
                ${chipBox("dangerSign", "VOMITS_EVERYTHING", "Vomits everything", hasDanger("VOMITS_EVERYTHING"))}
                ${chipBox("dangerSign", "LETHARGIC_OR_UNCONSCIOUS", "Lethargic / unusually drowsy", hasDanger("LETHARGIC_OR_UNCONSCIOUS"))}
                ${chipBox("dangerSign", "FAST_BREATHING_OR_CHEST_INDRAWING", "Fast breathing / chest in-drawing", hasDanger("FAST_BREATHING_OR_CHEST_INDRAWING"))}
                ${chipBox("dangerSign", "CHEST_PAIN_OR_PRESSURE", "Chest pain / severe breathing difficulty", hasDanger("CHEST_PAIN_OR_PRESSURE"))}
              </div>
            </div>
          </fieldset>

          <fieldset class="predictai-wizard-pane" data-step-pane="6" ${step === 6 ? "" : "hidden"}>
            <legend class="predictai-fieldset-label">Step 6: Medical History &amp; Exposure Risk Factors</legend>
            <div class="predictai-assessment-fieldset">
              <strong class="predictai-fieldset-label">Existing Conditions &amp; History (merged with Vault when consent is active)</strong>
              <div class="predictai-badge-row">
                ${chipBox("medicalHistory", "DIABETES", "Diabetes", hasCond("DIABETES"))}
                ${chipBox("medicalHistory", "HYPERTENSION_HEART", "Heart / High BP", hasCond("HYPERTENSION_HEART"))}
                ${chipBox("medicalHistory", "ASTHMA_COPD", "Asthma / COPD", hasCond("ASTHMA_COPD"))}
                ${chipBox("medicalHistory", "KIDNEY_DISEASE", "Kidney condition", hasCond("KIDNEY_DISEASE"))}
                ${chipBox("medicalHistory", "PRIOR_CANCER_HISTORY", "Past cancer history", hasCond("PRIOR_CANCER_HISTORY"))}
                ${chipBox("medicalHistory", "ACTIVE_IMMUNOSUPPRESSION", "Active chemo / immunosuppression", hasCond("ACTIVE_IMMUNOSUPPRESSION"))}
                ${chipBox("medicalHistory", "PREGNANCY", "Currently pregnant", hasCond("PREGNANCY"))}
              </div>
              <strong class="predictai-fieldset-label" style="margin-top:6px;">Seasonal &amp; Environmental Risk Factors</strong>
              <div class="predictai-badge-row">
                ${chipBox("riskFactor", "MOSQUITO_EXPOSURE", "Mosquitoes / standing water", hasRisk("MOSQUITO_EXPOSURE"))}
                ${chipBox("riskFactor", "UNSAFE_WATER_FOOD", "Untreated water / outside food", hasRisk("UNSAFE_WATER_FOOD"))}
                ${chipBox("riskFactor", "OUTBREAK_CONTACT", "Close contact with unwell person", hasRisk("OUTBREAK_CONTACT"))}
                ${chipBox("riskFactor", "HEAT_EXPOSURE", "Outdoor heat exposure", hasRisk("HEAT_EXPOSURE"))}
                ${chipBox("riskFactor", "INDOOR_SMOKE_DUST", "Dust / damp mould / smoke", hasRisk("INDOOR_SMOKE_DUST"))}
                ${chipBox("riskFactor", "INCOMPLETE_IMMUNIZATION", "Missed / uncertain vaccination", hasRisk("INCOMPLETE_IMMUNIZATION"))}
              </div>
            </div>
          </fieldset>

          <fieldset class="predictai-wizard-pane" data-step-pane="7" ${step === 7 ? "" : "hidden"}>
            <legend class="predictai-fieldset-label">Step 7: Review Assessment Summary</legend>
            <div class="predictai-rec-grid">
              <div class="predictai-rec-box">
                <strong>Population &amp; Profile</strong>
                <p style="margin:0;">Group: <strong>${escapeHtml(d.populationGroup || "Auto-detected")}</strong> · Age: <strong>${escapeHtml(d.populationGroup === "infant" ? `${d.ageMonths || "Profile"} mo` : `${d.ageYears || "Profile"} yr`)}</strong> · Gender: <strong>${escapeHtml(d.gender)}</strong></p>
              </div>
              <div class="predictai-rec-box">
                <strong>Symptoms &amp; Vitals</strong>
                <p style="margin:0;">${d.symptoms.length ? escapeHtml(d.symptoms.join(", ")) : "No active symptoms (Asymptomatic Preventive Check)"} · Severity: <strong>${escapeHtml(d.severity)}</strong>${d.durationDays ? ` · ${escapeHtml(d.durationDays)}d` : ""}${d.feverCelsius ? ` · ${escapeHtml(d.feverCelsius)}°C` : ""}</p>
              </div>
              <div class="predictai-rec-box">
                <strong>Medical History &amp; Risk Factors</strong>
                <p style="margin:0;">Conditions: ${d.medicalHistory.length ? escapeHtml(d.medicalHistory.join(", ")) : "None selected"} · Risk factors: ${d.riskFactors.length ? escapeHtml(d.riskFactors.join(", ")) : "None selected"}</p>
              </div>
            </div>
          </fieldset>

          <div class="predictai-wizard-nav">
            <div>
              ${step > 1 ? `<button class="button ghost small" type="button" data-predictai-action="assessment-prev">← Back</button>` : ""}
              <button class="button ghost small" type="submit">Asymptomatic / Quick Submit</button>
            </div>
            <div>
              ${step < 7
                ? `<button class="button small" type="button" data-predictai-action="assessment-next">Next Step →</button>`
                : `<button class="button small" type="submit">Run Disease Predictor Assessment</button>`}
            </div>
          </div>
        </form>
      </section>
    `;
  }

  function renderDiseaseAnalyticsSection(outlook, regionalTrends) {
    const activeTab = state.patient.analyticsTab || "trend";
    const allTrends = (regionalTrends && regionalTrends.length)
      ? regionalTrends
      : (outlook?.regionalDiseaseTrends || []);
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

    let bodyHtml = "";
    if (state.patient.loading && !outlook) {
      bodyHtml = `<div class="predictai-skeleton-box" aria-hidden="true"></div>`;
    } else if (activeTab === "trend") {
      bodyHtml = primary
        ? `<div class="predictai-chart-card">
             <div class="predictai-rec-head">
               <strong>${escapeHtml(primary.diseaseName)} · ${escapeHtml(primary.district)}, ${escapeHtml(primary.state)} (${escapeHtml(primary.cadence)})</strong>
               <div class="predictai-badge-row">${renderDataTag(primary.dataTag)}${primary.forecastPoints?.length ? renderDataTag("FORECAST") : ""}</div>
             </div>
             ${core.buildSvgTrendChart({
               historical: sliceHist(primary.historicalSeries),
               forecasts: primary.forecastPoints || [],
               title: `${primary.diseaseName} Observed vs Future Forecast`,
               yUnit: "Cases"
             })}
             <div class="predictai-legend">
               <span><i class="predictai-dot is-obs"></i> Observed Historical</span>
               <span><i class="predictai-dot is-fc"></i> Future Forecast &amp; 80% Uncertainty Band</span>
             </div>
             <p class="predictai-muted" style="margin:0;">Source: ${escapeHtml(primary.source?.title || "Ingested Public Surveillance")} · Latest observed: <strong>${escapeHtml(primary.latestPeriod)}</strong> (${escapeHtml(primary.latestObservedCases)} cases)${primary.forecastPoints?.[0] ? ` · Future target ${escapeHtml(primary.forecastPoints[0].date)}: ${primary.forecastPoints[0].predictedCases} [${primary.forecastPoints[0].lower80}–${primary.forecastPoints[0].upper80}]` : ""}</p>
             ${primary.limitations?.length ? `<p class="predictai-muted" style="margin:0;">${escapeHtml(primary.limitations.join(" "))}</p>` : ""}
           </div>`
        : `<div class="predictai-chart-empty">No regional disease surveillance time-series ingested yet.</div>`;
    } else if (activeTab === "compare") {
      const byDiseaseMap = new Map();
      filtered.forEach(t => {
        const cur = byDiseaseMap.get(t.diseaseName) || { label: t.diseaseName, value: 0, meta: t.latestPeriod };
        cur.value += Number(t.latestObservedCases || 0);
        byDiseaseMap.set(t.diseaseName, cur);
      });
      bodyHtml = `<div class="predictai-chart-card">
        <strong>Disease Comparison (${selectedDistrict === "ALL" ? "Across Available Districts" : escapeHtml(selectedDistrict)})</strong>
        ${core.buildSvgComparisonChart({ items: Array.from(byDiseaseMap.values()), title: "Disease Case Comparison", unit: "cases" })}
      </div>`;
    } else if (activeTab === "heatmap") {
      bodyHtml = `<div class="predictai-chart-card">
        <strong>Seasonal &amp; Annual Disease Activity Matrix</strong>
        ${core.buildSeasonalHeatmapHtml({ trends: filtered })}
      </div>`;
    } else if (activeTab === "regional") {
      const byDistrictMap = new Map();
      allTrends
        .filter(t => selectedDisease === "ALL" || t.diseaseName === selectedDisease)
        .forEach(t => {
          const cur = byDistrictMap.get(t.district) || { label: t.district, value: 0, meta: t.latestPeriod, accent: "#173F78" };
          cur.value += Number(t.latestObservedCases || 0);
          byDistrictMap.set(t.district, cur);
        });
      const ranked = Array.from(byDistrictMap.values()).sort((a, b) => b.value - a.value).slice(0, 10);
      bodyHtml = `<div class="predictai-chart-card">
        <strong>Regional / District Surveillance Comparison (${selectedDisease === "ALL" ? "All Tracked Diseases" : escapeHtml(selectedDisease)})</strong>
        ${core.buildSvgComparisonChart({ items: ranked, title: "District Surveillance Comparison", unit: "cases" })}
      </div>`;
    } else if (activeTab === "weather") {
      const monthlyCli = outlook?.weatherSummary?.historicalClimateMonthly || [];
      const fc14 = outlook?.weatherSummary?.upcoming14Day || [];
      bodyHtml = `<div class="predictai-chart-card">
        <div class="predictai-rec-head">
          <strong>Weather &amp; Seasonal Climate Analysis — ${escapeHtml(outlook?.city?.name || "Bengaluru")}</strong>
          <span class="predictai-tag is-public">${escapeHtml(outlook?.weatherSummary?.attribution || "NASA POWER / Open-Meteo")}</span>
        </div>
        ${core.buildSvgWeatherClimateChart({ monthlyClimate: monthlyCli, forecast14: fc14, title: "Seasonal Rainfall & Mean Temperature Pattern" })}
        <div class="predictai-legend">
          <span><i class="predictai-dot is-obs"></i> Monthly Avg Rainfall (mm)</span>
          <span><i class="predictai-dot is-temp"></i> Monthly Mean Temperature (°C)</span>
        </div>
        ${fc14.length ? `<p class="predictai-muted" style="margin:0;">Open-Meteo 14-day window (${escapeHtml(fc14[0].date)} to ${escapeHtml(fc14[fc14.length - 1].date)}): Max ${escapeHtml(fc14[0].tempMaxC ?? "N/A")}°C / Min ${escapeHtml(fc14[0].tempMinC ?? "N/A")}°C${fc14[0].rhMeanPct != null ? ` · RH ${escapeHtml(fc14[0].rhMeanPct)}%` : ""}</p>` : ""}
      </div>`;
    }

    return `
      <section class="predictai-panel predictai-animate-in" aria-label="Interactive Disease Analytics">
        <div class="predictai-rec-head">
          <div>
            <h2>Interactive Disease &amp; Climate Analytics — ${escapeHtml(outlook?.city?.name || "Bengaluru")}</h2>
            <p class="predictai-muted">${escapeHtml(outlook?.dataCompletenessNote || "")}</p>
          </div>
          <div class="predictai-badge-row">
            <select class="predictai-mini-select" aria-label="Filter by disease" data-predictai-action="analytics-disease">
              <option value="ALL" ${selectedDisease === "ALL" ? "selected" : ""}>All Diseases</option>
              ${diseases.map(dn => `<option value="${escapeHtml(dn)}" ${selectedDisease === dn ? "selected" : ""}>${escapeHtml(dn)}</option>`).join("")}
            </select>
            <select class="predictai-mini-select" aria-label="Filter by district" data-predictai-action="analytics-district">
              <option value="ALL" ${selectedDistrict === "ALL" ? "selected" : ""}>All Districts (${districts.length})</option>
              ${districts.map(dist => `<option value="${escapeHtml(dist)}" ${selectedDistrict === dist ? "selected" : ""}>${escapeHtml(dist)}</option>`).join("")}
            </select>
            <select class="predictai-mini-select" aria-label="Filter date range" data-predictai-action="analytics-range">
              <option value="all" ${state.patient.analyticsDateRange === "all" ? "selected" : ""}>All Historical Years</option>
              <option value="recent3" ${state.patient.analyticsDateRange === "recent3" ? "selected" : ""}>Latest 3 Periods</option>
            </select>
          </div>
        </div>

        <nav class="predictai-tabs" aria-label="Analytics Chart Views">
          ${[
            ["trend", "Disease Trend & Forecast"],
            ["compare", "Disease Comparison"],
            ["heatmap", "Seasonal / Annual Heatmap"],
            ["regional", "Regional Comparison"],
            ["weather", "Weather & Climate Analysis"]
          ].map(([k, lbl]) => `<button type="button" class="predictai-tab-btn ${activeTab === k ? "is-active" : ""}" data-predictai-analytics-tab="${k}">${escapeHtml(lbl)}</button>`).join("")}
        </nav>

        ${bodyHtml}
        <div id="predictaiChartTooltip" class="predictai-tooltip-bar" role="status" aria-live="polite">Hover or focus any chart point or bar to inspect exact verified observation or forecast values.</div>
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

    return `
      <section class="predictai-experience" data-predictai-view="patient" aria-label="Disease Predictor">
        <header class="predictai-header-card predictai-animate-in">
          <div class="predictai-brand">
            <div class="predictai-logo" aria-hidden="true">P</div>
            <div class="predictai-copy">
              <strong>Disease Predictor</strong>
              <small>CareSphere PredictAI · Seasonal, Geographical &amp; Personal Health Intelligence</small>
            </div>
          </div>
          <div class="predictai-badge-row">
            ${renderDataTag("PUBLIC_DATA")}
            ${renderDataTag("HISTORICAL_DATA")}
            ${renderDataTag("FORECAST")}
            <button class="button ghost small" type="button" data-predictai-action="refresh-patient">↻ Refresh</button>
          </div>
        </header>

        <div class="predictai-disclaimer" role="note">
          <strong>Medical Safety Notice:</strong> ${escapeHtml(summary?.disclaimer || "Decision-support guidance only — not a medical diagnosis, prescription, or probability of personal illness. Call 108 / 112 immediately for emergencies.")}
        </div>

        ${state.patient.error ? `<div class="predictai-state is-error" role="alert">${escapeHtml(state.patient.error)}</div>` : ""}
        ${state.patient.statusMsg ? `<div class="predictai-state">${escapeHtml(state.patient.statusMsg)}</div>` : ""}
        ${state.patient.loading ? `<div class="predictai-state" role="status">Loading regional disease forecasts, weather outlook, and authorized personal health intelligence...</div>` : ""}

        ${renderPatientOverviewCards({ summary, outlook, trends: regionalTrends, isAuthPatient, vaultConsentChecked })}
        ${renderEscalationBanner(state.patient.lastEscalation)}
        ${renderEscalationBanner(summary?.urgentEscalations)}

        ${isAuthPatient ? `
          <section class="predictai-panel predictai-animate-in" aria-label="Profile Scope and Explicit Consent">
            <div class="predictai-rec-head">
              <div>
                <h3>Personalisation &amp; Guardian Profile Controls</h3>
                <p class="predictai-muted">Choose whose preventive intelligence to inspect and control explicit Health Vault consent.</p>
              </div>
              <div class="predictai-badge-row">
                <button class="button ghost small" type="button" data-predictai-action="toggle-dependent-form">＋ Register Child / Dependent</button>
                <button class="button ghost small" type="button" data-predictai-action="toggle-clinical-form">Update Clinical History Flags</button>
              </div>
            </div>

            <div class="predictai-form-grid">
              <label>
                Active Health Profile
                <select data-predictai-action="select-dependent">
                  <option value="" ${!state.patient.selectedDependentId ? "selected" : ""}>My Adult / Primary Profile (${escapeHtml(user?.profile?.fullName || "Self")})</option>
                  ${state.patient.dependents.map(d => `<option value="${escapeHtml(d.id)}" ${state.patient.selectedDependentId === d.id ? "selected" : ""}>Child: ${escapeHtml(d.displayName)} (${escapeHtml(d.ageGroup?.label || "Minor")})</option>`).join("")}
                </select>
              </label>
              <div style="display:flex;align-items:end;">
                <label class="predictai-check-row">
                  <input type="checkbox" data-predictai-action="toggle-vault-consent" ${vaultConsentChecked ? "checked" : ""}>
                  <span>Allow Disease Predictor to analyse my authorized Health Vault privately inside CareSphere (opt-in; never shared externally)</span>
                </label>
              </div>
            </div>

            ${state.patient.showDependentForm ? `
              <form class="predictai-form" data-predictai-form="add-dependent" style="border-top:1px solid var(--cs-border,#E2E8F0);padding-top:14px;">
                <h4>Register Paediatric Child / Dependent (0–17 years)</h4>
                <div class="predictai-form-grid">
                  <label>Child Name<input name="displayName" required maxlength="120" placeholder="Child's name"></label>
                  <label>Date of Birth<input name="dateOfBirth" type="date" required></label>
                  <label>Biological Sex (for WHO growth curves)<select name="gender" required><option value="female">Female</option><option value="male">Male</option></select></label>
                  <label>Guardian Relationship<select name="relationship" required><option value="MOTHER">Mother</option><option value="FATHER">Father</option><option value="LEGAL_GUARDIAN">Legal Guardian</option></select></label>
                  <label>Gestational Weeks at Birth (optional)<input name="gestationalWeeks" type="number" min="22" max="44" placeholder="e.g. 38 or 34 if preterm"></label>
                  <label>Birth Weight in Grams (optional)<input name="birthWeightGrams" type="number" min="400" max="6500" placeholder="e.g. 3100"></label>
                  <label>Feeding Mode (if infant/toddler)<input name="feedingMode" maxlength="60" placeholder="e.g. Exclusive breastfeeding"></label>
                  <label>Documented Allergies (optional)<input name="allergies" maxlength="250" placeholder="e.g. Peanuts, penicillin, or none"></label>
                  <label>Known Chronic / Congenital Conditions (optional)<input name="chronicConditions" maxlength="250" placeholder="e.g. Childhood asthma or none"></label>
                  <label>Neonatal / NICU Notes (optional)<input name="neonatalNotes" maxlength="300" placeholder="Optional clinical summary"></label>
                </div>
                <label class="predictai-check-row" style="margin:8px 0;">
                  <input type="checkbox" name="guardianConsentGiven" required>
                  <span>I confirm I am the child's parent/legal guardian and grant verifiable consent under DPDP Act 2023 §9 for paediatric preventive guidance.</span>
                </label>
                <button class="button small" type="submit">Save Child Profile</button>
              </form>
            ` : ""}

            ${state.patient.showClinicalForm ? `
              <form class="predictai-form" data-predictai-form="clinical-context" style="border-top:1px solid var(--cs-border,#E2E8F0);padding-top:14px;">
                <h4>Structured Oncology &amp; Special Clinical Context (Optional)</h4>
                <p class="predictai-muted">Past cancer history alone is never treated as active immunosuppression unless active therapy or immunosuppression is documented below.</p>
                <div class="predictai-form-grid">
                  <label class="predictai-check-row"><input type="checkbox" name="hasPriorCancerHistory"><span>Previous cancer diagnosis (past history)</span></label>
                  <label class="predictai-check-row"><input type="checkbox" name="inActiveCancerTreatment"><span>Currently receiving chemotherapy / active oncology treatment</span></label>
                  <label class="predictai-check-row"><input type="checkbox" name="documentedImmunosuppression"><span>Documented immune suppression</span></label>
                  <label class="predictai-check-row"><input type="checkbox" name="isPregnant"><span>Currently pregnant</span></label>
                </div>
                <button class="button small" type="submit" style="margin-top:8px;">Save Clinical Context</button>
              </form>
            ` : ""}
          </section>

          ${renderGuidedAssessmentWizard()}
          ${renderDiseaseAssessmentResults(state.patient.assessmentResult)}
        ` : `
          <div class="predictai-state is-warning">
            <strong>Signed-out Preview — Public Regional Disease Outlook Only</strong>
            <span>Sign in as a Patient to unlock the 7-Step Disease Predictor Assessment, Health Vault Personalisation, and Paediatric Tracking.</span>
          </div>
        `}

        ${renderPaediatricSection(summary)}
        ${renderDiseaseAnalyticsSection(outlook, regionalTrends)}

        ${summary?.recommendations?.length ? `
          <section class="predictai-panel predictai-animate-in" aria-label="Personalised Preventive Recommendations">
            <div class="predictai-rec-head">
              <h2>Personalised Preventive Health Cards (${summary.recommendations.length})</h2>
              <span class="predictai-tag is-live">Expandable Clinical Guidance</span>
            </div>
            ${summary.recommendations.map((card, i) => renderRecommendationCard(card, i)).join("")}
          </section>
        ` : ""}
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
      const mon = data.monitoringSummary || {};
      return `
        <div class="predictai-badge-row">
          ${renderDataTag("PUBLIC_DATA")}
          ${renderDataTag("FORECAST")}
          <span class="predictai-tag is-blocked">IHIP Live Feed: ${escapeHtml(data.liveSurveillanceStatus?.ihipLivePortal || "BLOCKED_EXTERNAL_ACCESS")}</span>
          <span class="predictai-muted">Discovered diseases: <strong>${escapeHtml(data.discoveredDiseasesCount || 0)}</strong> across categories: ${(data.discoveredCategories || []).map(c => escapeHtml(c)).join(", ") || "None"}</span>
        </div>
        ${mon.totalSeriesEvaluated !== undefined ? `<p class="predictai-muted">Monitoring: ${mon.totalSeriesEvaluated} series (${mon.fullSeasonalModels} full seasonal, ${mon.limitedHistoryModels} limited history, ${mon.experimentalBelowBaselineModels || 0} experimental below baseline, ${mon.insufficientHistorySeries} insufficient) · Latest observation: ${escapeHtml(mon.latestObservationDate || "N/A")}${data.weatherOutlook?.historicalClimateSummary ? ` · Climate avg: ${escapeHtml(data.weatherOutlook.historicalClimateSummary.meanTempC ?? "N/A")}°C / ${escapeHtml(data.weatherOutlook.historicalClimateSummary.meanHumidityPct ?? "N/A")}% RH` : ""}</p>` : ""}
        ${trends.length === 0 ? `<div class="predictai-state is-warning">No disease surveillance series matched your filters yet.</div>` : ""}
        <div class="predictai-section-grid">
          ${trends.slice(0, 6).map(t => `
            <article class="predictai-chart-card">
              <div class="predictai-rec-head">
                <div>
                  <strong>${escapeHtml(t.diseaseName)} · ${escapeHtml(t.district)}, ${escapeHtml(t.state)}</strong>
                  <div class="predictai-muted">${escapeHtml(t.category)} · Cadence: ${escapeHtml(t.cadence)} (${t.observationsCount} pts)</div>
                </div>
                <div class="predictai-badge-row">
                  ${renderDataTag(t.dataTag)}
                  ${t.forecastStatus === "EXPERIMENTAL_BELOW_BASELINE" ? `<span class="predictai-tag is-demo">Experimental (Below Baseline)</span>` : ""}
                </div>
              </div>
              ${core.buildSvgTrendChart({ historical: t.historicalSeries, forecasts: t.forecastPoints, title: `${t.diseaseName} ${t.district}` })}
              <div class="predictai-muted" style="margin-top:6px;">
                Latest observed (${escapeHtml(t.latestPeriod)}): <strong>${escapeHtml(t.latestObservedCases)}</strong> · Model: <strong>${escapeHtml(t.modelName)}</strong> (${escapeHtml(t.forecastStatus)})
                ${t.evaluation ? `<br>Backtest vs ${escapeHtml(t.baselineModel)}: MAE=${t.evaluation.mae} (Baseline=${t.evaluation.baselineMae}), RMSE=${t.evaluation.rmse}${t.evaluation.wape !== null && t.evaluation.wape !== undefined ? `, WAPE=${t.evaluation.wape}%` : ""}${t.evaluation.smape !== null && t.evaluation.smape !== undefined ? `, sMAPE=${t.evaluation.smape}%` : ""}${t.evaluation.mape !== null ? `, MAPE=${t.evaluation.mape}%` : ""}` : ""}
              </div>
              ${t.limitations?.length ? `<p class="predictai-muted" style="margin-top:4px;">Limitations: ${escapeHtml(t.limitations.join(" "))}</p>` : ""}
            </article>
          `).join("")}
        </div>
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
            <h3>Dataset Provenance Registry & Validated CSV Ingestion</h3>
            <p class="predictai-muted">All ingested datasets require publisher provenance, license class, geographic coverage, and strict column validation. Do not upload identifiable patient data.</p>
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
              </div>
              <label>CSV File (UTF-8)<input type="file" name="csvFile" accept=".csv,text/csv" required></label>
              <button class="button small" type="submit" style="margin-top:8px;">Validate & Ingest Provenance Dataset</button>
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
      const res = await client.assessPredictDiseaseRisk({
        dependentId: state.patient.selectedDependentId || null,
        populationGroup: fd.get("populationGroup") || null,
        ageYears: fd.get("ageYears") || null,
        ageMonths: fd.get("ageMonths") || null,
        gender: fd.get("gender") || "unspecified",
        severity: fd.get("severity") || "mild",
        durationDays: fd.get("durationDays") || null,
        feverCelsius: fd.get("feverCelsius") || null,
        symptoms: fd.getAll("symptom"),
        medicalHistory: fd.getAll("medicalHistory"),
        riskFactors: fd.getAll("riskFactor"),
        dangerSigns: fd.getAll("dangerSign")
      });
      if (res.success && res.data?.assessment) {
        state.patient.assessmentResult = res.data.assessment;
        state.patient.lastEscalation = res.data.assessment.urgentEscalations || null;
        state.patient.error = "";
        state.patient.statusMsg = "Disease Predictor risk assessment completed.";
        refreshView();
      } else {
        state.patient.error = res.error || "Unable to complete disease risk assessment.";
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
      const res = await client.ingestPredictDataset({
        moduleType: mod,
        csvText,
        provenance: {
          module: mod,
          dataTag: fd.get("dataTag"),
          title: fd.get("title"),
          publisher: fd.get("publisher"),
          sourceUrl: fd.get("sourceUrl"),
          licenseName: fd.get("licenseName"),
          geographicCoverage: fd.get("geographicCoverage"),
          cadence: fd.get("cadence")
        }
      });
      state.admin.statusMsg = res.success ? `Ingested ${res.data?.inserted ?? 0} validated observation(s).` : "";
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
