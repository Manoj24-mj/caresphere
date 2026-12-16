(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.CareSpherePredictAICore = api;
})(typeof window === "undefined" ? null : window, function () {
  "use strict";

  const diseaseHeaders = ["date", "area", "cases"];
  const resourceHeaders = ["date", "area", "item", "daily_demand", "usable_stock", "lead_time_days"];

  function parseCsv(text) {
    const rows = [];
    let row = [];
    let value = "";
    let quoted = false;
    const source = String(text).replace(/^\uFEFF/, "");

    for (let index = 0; index < source.length; index += 1) {
      const character = source[index];
      if (quoted) {
        if (character === '"' && source[index + 1] === '"') {
          value += '"';
          index += 1;
        } else if (character === '"') {
          quoted = false;
        } else {
          value += character;
        }
      } else if (character === '"' && value.length === 0) {
        quoted = true;
      } else if (character === ",") {
        row.push(value.trim());
        value = "";
      } else if (character === "\n" || character === "\r") {
        if (character === "\r" && source[index + 1] === "\n") index += 1;
        row.push(value.trim());
        if (row.some(cell => cell !== "")) rows.push(row);
        row = [];
        value = "";
      } else {
        value += character;
      }
    }

    if (quoted) throw new Error("CSV contains an unclosed quoted field.");
    row.push(value.trim());
    if (row.some(cell => cell !== "")) rows.push(row);
    if (rows.length < 2) throw new Error("CSV must include a header and at least one data row.");
    const headers = rows.shift().map(header => header.trim().toLowerCase());
    if (headers.some(header => !header)) throw new Error("CSV headers cannot be empty.");
    if (new Set(headers).size !== headers.length) throw new Error("CSV headers must be unique.");
    return rows.map((cells, index) => ({
      line: index + 2,
      extraCells: cells.slice(headers.length).filter(cell => cell !== ""),
      values: Object.fromEntries(headers.map((header, cellIndex) => [header, cells[cellIndex] || ""]))
    }));
  }

  function isValidDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }

  function validateDataset(text, type) {
    const rows = parseCsv(text);
    const requiredHeaders = type === "disease" ? diseaseHeaders : resourceHeaders;
    const headers = Object.keys(rows[0].values);
    const missingHeaders = requiredHeaders.filter(header => !headers.includes(header));
    if (missingHeaders.length) {
      return {
        records: [], errors: [`Missing required columns: ${missingHeaders.join(", ")}.`],
        warnings: [], missingValues: 0, duplicates: 0, rowCount: rows.length
      };
    }

    const errors = [];
    const warnings = [];
    const records = [];
    const seen = new Set();
    let missingValues = 0;
    let duplicates = 0;

    rows.forEach(({ line, values, extraCells }) => {
      if (extraCells.length) {
        errors.push(`Row ${line}: contains values without matching headers.`);
        return;
      }
      const required = type === "disease" ? diseaseHeaders : resourceHeaders;
      const emptyFields = required.filter(field => !values[field]);
      if (emptyFields.length) {
        missingValues += emptyFields.length;
        errors.push(`Row ${line}: missing ${emptyFields.join(", ")}.`);
        return;
      }
      if (!isValidDate(values.date)) {
        errors.push(`Row ${line}: date must use a valid YYYY-MM-DD value.`);
        return;
      }

      let record;
      if (type === "disease") {
        const cases = Number(values.cases);
        if (!Number.isFinite(cases) || cases < 0) {
          errors.push(`Row ${line}: cases must be a non-negative number.`);
          return;
        }
        record = {
          date: values.date,
          area: values.area,
          disease: values.disease || "",
          category: values.category || "",
          cases
        };
      } else {
        const dailyDemand = Number(values.daily_demand);
        const usableStock = Number(values.usable_stock);
        const leadTimeDays = Number(values.lead_time_days);
        if (![dailyDemand, usableStock, leadTimeDays].every(Number.isFinite)
          || dailyDemand < 0 || usableStock < 0 || leadTimeDays < 0) {
          errors.push(`Row ${line}: daily_demand, usable_stock and lead_time_days must be non-negative numbers.`);
          return;
        }
        record = {
          date: values.date, area: values.area, item: values.item,
          dailyDemand, usableStock, leadTimeDays
        };
      }

      const identity = [record.date, record.area, record.disease || "", record.item || ""].join("|").toLowerCase();
      if (seen.has(identity)) {
        duplicates += 1;
        warnings.push(`Row ${line}: duplicate date and location/item was ignored.`);
        return;
      }
      seen.add(identity);
      records.push(record);
    });

    if (missingValues) warnings.push(`${missingValues} required value(s) were missing; affected rows were excluded.`);
    const grouped = groupRecords(records);
    Object.values(grouped).forEach(group => {
      const sortedDates = group.map(record => record.date).sort();
      const hasGap = sortedDates.some((date, index) => index > 0
        && (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${sortedDates[index - 1]}T00:00:00Z`)) > 86400000);
      if (hasGap) warnings.push("Date gaps found; missing days are not imputed.");
    });
    return { records, errors, warnings, missingValues, duplicates, rowCount: rows.length };
  }

  function groupRecords(records) {
    return records.reduce((groups, record) => {
      const key = `${record.area}|${record.disease || ""}|${record.item || ""}`;
      (groups[key] ||= []).push(record);
      return groups;
    }, {});
  }

  function escapeSvgText(str) {
    return String(str || "").replace(/[&<>"']/g, ch => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[ch]);
  }

  /**
   * Renders an accessible inline SVG time-series chart clearly distinguishing
   * HISTORICAL / PUBLIC observations (solid blue line) from FORECAST points
   * (dashed purple line + shaded 80% uncertainty band).
   */
  function buildSvgTrendChart({
    historical = [],
    currentEstimate = null,
    forecasts = [],
    title = "Trend & Forecast",
    yUnit = "Cases",
    emptyMessage = "No chart observations available yet."
  } = {}) {
    const histPts = (historical || []).map(p => ({
      date: p.date,
      val: Math.max(0, Number(p.cases ?? p.value ?? 0))
    })).filter(p => Number.isFinite(p.val));

    const curPt = currentEstimate && currentEstimate.reliable && Number.isFinite(Number(currentEstimate.estimatedCurrentCases ?? currentEstimate.value))
      ? [{
          date: currentEstimate.estimatedAtDate || currentEstimate.date || new Date().toISOString().slice(0, 10),
          val: Math.max(0, Number(currentEstimate.estimatedCurrentCases ?? currentEstimate.value)),
          low: Math.max(0, Number(currentEstimate.lower80 ?? currentEstimate.estimatedCurrentCases ?? 0)),
          high: Math.max(0, Number(currentEstimate.upper80 ?? currentEstimate.estimatedCurrentCases ?? 0))
        }]
      : [];

    const fcPts = (forecasts || []).map(p => ({
      date: p.date,
      val: Math.max(0, Number(p.predictedCases ?? p.predictedValue ?? 0)),
      low: Math.max(0, Number(p.lower80 ?? p.predictedCases ?? p.predictedValue ?? 0)),
      high: Math.max(0, Number(p.upper80 ?? p.predictedCases ?? p.predictedValue ?? 0))
    })).filter(p => Number.isFinite(p.val));

    const allPoints = [...histPts, ...curPt, ...fcPts];
    if (allPoints.length === 0) {
      return `<div class="predictai-chart-empty" role="status">${escapeSvgText(emptyMessage)}</div>`;
    }

    const w = 540;
    const h = 190;
    const padL = 48;
    const padR = 18;
    const padT = 22;
    const padB = 34;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const maxVal = Math.max(
      1,
      ...histPts.map(p => p.val),
      ...curPt.map(p => Math.max(p.val, p.high)),
      ...fcPts.map(p => Math.max(p.val, p.high))
    );
    const midVal = Math.round(maxVal / 2);
    const xAt = idx => (allPoints.length === 1 ? padL + plotW / 2 : padL + (idx / (allPoints.length - 1)) * plotW);
    const yAt = val => padT + plotH - (Math.max(0, val) / maxVal) * plotH;

    const histCoords = histPts.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.val).toFixed(1)}`);
    const lastHistIdx = Math.max(0, histPts.length - 1);
    const curStartIdx = histPts.length;
    const fcStartGlobalIdx = histPts.length + curPt.length;

    const polyNodes = [];
    if (curPt.length > 0 || fcPts.length > 0) {
      if (histPts.length > 0) {
        const lastH = histPts[lastHistIdx];
        polyNodes.push({ x: xAt(lastHistIdx), yLow: yAt(lastH.val), yHigh: yAt(lastH.val) });
      }
      curPt.forEach((p, idx) => {
        polyNodes.push({ x: xAt(curStartIdx + idx), yLow: yAt(p.low), yHigh: yAt(p.high) });
      });
      fcPts.forEach((p, idx) => {
        polyNodes.push({ x: xAt(fcStartGlobalIdx + idx), yLow: yAt(p.low), yHigh: yAt(p.high) });
      });
    }

    const bandPath = polyNodes.length >= 2
      ? `M ${polyNodes.map(c => `${c.x.toFixed(1)},${c.yHigh.toFixed(1)}`).join(" L ")} L ${polyNodes.slice().reverse().map(c => `${c.x.toFixed(1)},${c.yLow.toFixed(1)}`).join(" L ")} Z`
      : "";

    const curLinePts = [];
    if (curPt.length > 0) {
      if (histPts.length > 0) curLinePts.push(`${xAt(lastHistIdx).toFixed(1)},${yAt(histPts[lastHistIdx].val).toFixed(1)}`);
      curLinePts.push(`${xAt(curStartIdx).toFixed(1)},${yAt(curPt[0].val).toFixed(1)}`);
    }

    const fcLinePts = [];
    if (fcPts.length > 0) {
      if (curPt.length > 0) fcLinePts.push(`${xAt(curStartIdx).toFixed(1)},${yAt(curPt[0].val).toFixed(1)}`);
      else if (histPts.length > 0) fcLinePts.push(`${xAt(lastHistIdx).toFixed(1)},${yAt(histPts[lastHistIdx].val).toFixed(1)}`);
      fcPts.forEach((p, idx) => fcLinePts.push(`${xAt(fcStartGlobalIdx + idx).toFixed(1)},${yAt(p.val).toFixed(1)}`));
    }

    const firstLabel = escapeSvgText(String(allPoints[0].date || "").slice(0, 10));
    const midPoint = allPoints.length >= 3 ? allPoints[Math.floor(allPoints.length / 2)] : null;
    const lastLabel = escapeSvgText(String(allPoints[allPoints.length - 1].date || "").slice(0, 10));

    return `<svg class="predictai-chart-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${escapeSvgText(title)}">
      <line x1="${padL}" y1="${padT}" x2="${w - padR}" y2="${padT}" stroke="#E2E8F0" stroke-dasharray="2,3" stroke-width="1" />
      <line x1="${padL}" y1="${(padT + plotH / 2).toFixed(1)}" x2="${w - padR}" y2="${(padT + plotH / 2).toFixed(1)}" stroke="#E2E8F0" stroke-dasharray="2,3" stroke-width="1" />
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#CBD5E1" stroke-width="1" />
      <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="#CBD5E1" stroke-width="1" />
      <text x="${padL - 6}" y="${padT + 8}" font-size="10" text-anchor="end" fill="#64748B">${Math.round(maxVal)}</text>
      <text x="${padL - 6}" y="${(padT + plotH / 2 + 3).toFixed(1)}" font-size="10" text-anchor="end" fill="#64748B">${midVal}</text>
      <text x="${padL - 6}" y="${padT + plotH}" font-size="10" text-anchor="end" fill="#64748B">0</text>
      <text x="${padL + 2}" y="${padT - 7}" font-size="9.5" font-weight="700" fill="#475569">${escapeSvgText(yUnit)}</text>
      <text x="${padL}" y="${h - 8}" font-size="10" fill="#64748B">${firstLabel}</text>
      ${midPoint ? `<text x="${(padL + plotW / 2).toFixed(1)}" y="${h - 8}" font-size="10" text-anchor="middle" fill="#64748B">${escapeSvgText(String(midPoint.date || "").slice(0, 10))}</text>` : ""}
      <text x="${w - padR}" y="${h - 8}" font-size="10" text-anchor="end" fill="#64748B">${lastLabel}</text>
      ${bandPath ? `<path d="${bandPath}" fill="rgba(13, 148, 136, 0.14)" />` : ""}
      ${histCoords.length >= 2 ? `<polyline class="predictai-line-anim" fill="none" stroke="#173F78" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" points="${histCoords.join(" ")}" />` : ""}
      ${curLinePts.length >= 2 ? `<polyline class="predictai-line-anim is-nowcast-line" fill="none" stroke="#D97706" stroke-width="2.4" stroke-dasharray="3,3" stroke-linecap="round" points="${curLinePts.join(" ")}" />` : ""}
      ${fcLinePts.length >= 2 ? `<polyline class="predictai-line-anim is-forecast-line" fill="none" stroke="#0D9488" stroke-width="2.5" stroke-dasharray="5,4" stroke-linecap="round" points="${fcLinePts.join(" ")}" />` : ""}
      ${histPts.map((p, i) => {
        const cx = xAt(i).toFixed(1);
        const cy = yAt(p.val).toFixed(1);
        const tip = `${String(p.date || "").slice(0, 10)} · Past Record: ${Math.round(p.val)} ${yUnit}`;
        return `<circle class="predictai-chart-pt" cx="${cx}" cy="${cy}" r="4.5" fill="#173F78" stroke="#FFFFFF" stroke-width="1.5" tabindex="0" data-predictai-tooltip="${escapeSvgText(tip)}"><title>${escapeSvgText(tip)}</title></circle>`;
      }).join("")}
      ${curPt.map((p, idx) => {
        const cx = xAt(curStartIdx + idx).toFixed(1);
        const cy = yAt(p.val).toFixed(1);
        const tip = `${String(p.date || "").slice(0, 10)} · Current Estimate: ${Math.round(p.val)} ${yUnit} (Possible Range: ${Math.round(p.low)}–${Math.round(p.high)})`;
        return `<line x1="${cx}" y1="${padT}" x2="${cx}" y2="${padT + plotH}" stroke="#D97706" stroke-width="1" stroke-dasharray="2,2" opacity="0.6" />
          <circle cx="${cx}" cy="${cy}" r="8" fill="rgba(217, 119, 6, 0.22)" />
          <circle class="predictai-chart-pt is-nowcast" cx="${cx}" cy="${cy}" r="5" fill="#D97706" stroke="#FFFFFF" stroke-width="1.6" tabindex="0" data-predictai-tooltip="${escapeSvgText(tip)}"><title>${escapeSvgText(tip)}</title></circle>`;
      }).join("")}
      ${fcPts.map((p, idx) => {
        const cx = xAt(fcStartGlobalIdx + idx).toFixed(1);
        const cy = yAt(p.val).toFixed(1);
        const tip = `${String(p.date || "").slice(0, 10)} · Future Prediction: ${Math.round(p.val)} ${yUnit} (Possible Range: ${Math.round(p.low)}–${Math.round(p.high)})`;
        return `<circle class="predictai-chart-pt is-forecast" cx="${cx}" cy="${cy}" r="4.5" fill="#0D9488" stroke="#FFFFFF" stroke-width="1.5" tabindex="0" data-predictai-tooltip="${escapeSvgText(tip)}"><title>${escapeSvgText(tip)}</title></circle>`;
      }).join("")}
    </svg>`;
  }

  function buildSvgComparisonChart({ items = [], title = "Comparison", unit = "cases", emptyMessage = "No comparison records available for this selection." } = {}) {
    const clean = (items || []).map(it => ({
      label: String(it.label || ""),
      value: Number(it.value ?? 0),
      meta: String(it.meta || ""),
      accent: it.accent || "#0D9488"
    })).filter(it => it.label && Number.isFinite(it.value));

    if (clean.length === 0) {
      return `<div class="predictai-chart-empty" role="status">${escapeSvgText(emptyMessage)}</div>`;
    }

    const rowH = 30;
    const padT = 14;
    const padB = 18;
    const padL = 132;
    const padR = 54;
    const w = 540;
    const h = Math.max(120, padT + padB + clean.length * rowH);
    const barMaxW = w - padL - padR;
    const maxVal = Math.max(1, ...clean.map(it => it.value));

    const bars = clean.map((it, idx) => {
      const y = padT + idx * rowH;
      const bw = Math.max(3, (it.value / maxVal) * barMaxW);
      const tip = `${it.label}: ${it.value} ${unit}${it.meta ? ` (${it.meta})` : ""}`;
      return `
        <g tabindex="0" data-predictai-tooltip="${escapeSvgText(tip)}">
          <title>${escapeSvgText(tip)}</title>
          <text x="${padL - 8}" y="${y + 17}" font-size="11" font-weight="600" text-anchor="end" fill="#334155">${escapeSvgText(it.label.slice(0, 20))}</text>
          <rect x="${padL}" y="${y + 5}" width="${barMaxW}" height="16" rx="5" fill="#F1F5F9" />
          <rect class="predictai-bar-anim" x="${padL}" y="${y + 5}" width="${bw.toFixed(1)}" height="16" rx="5" fill="${escapeSvgText(it.accent)}" />
          <text x="${(padL + bw + 6).toFixed(1)}" y="${y + 17}" font-size="10.5" font-weight="700" fill="#101B35">${escapeSvgText(it.value)}</text>
        </g>`;
    }).join("");

    return `<svg class="predictai-chart-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${escapeSvgText(title)}">${bars}</svg>`;
  }

  function buildSvgWeatherClimateChart({ monthlyClimate = [], forecast14 = [], title = "Seasonal Weather & Climate Pattern" } = {}) {
    if (Array.isArray(monthlyClimate) && monthlyClimate.length >= 3) {
      const w = 540;
      const h = 195;
      const padL = 44;
      const padR = 42;
      const padT = 22;
      const padB = 30;
      const plotW = w - padL - padR;
      const plotH = h - padT - padB;
      const maxRain = Math.max(10, ...monthlyClimate.map(m => Number(m.meanMonthlyPrecipMm) || 0));
      const temps = monthlyClimate.map(m => Number(m.meanTempC)).filter(Number.isFinite);
      const maxTemp = temps.length ? Math.max(35, ...temps) : 40;
      const minTemp = temps.length ? Math.min(10, ...temps) : 10;
      const stepW = plotW / monthlyClimate.length;

      const rainBars = monthlyClimate.map((m, i) => {
        const rain = Math.max(0, Number(m.meanMonthlyPrecipMm) || 0);
        const mLabel = m.monthLabel || m.label || `M${i + 1}`;
        const bh = (rain / maxRain) * plotH;
        const x = padL + i * stepW + stepW * 0.18;
        const y = padT + plotH - bh;
        const tip = `${mLabel}: Avg Rain ${rain} mm · Temp ${m.meanTempC ?? "N/A"}°C · RH ${m.meanHumidityPct ?? "N/A"}%`;
        return `<rect class="predictai-bar-anim" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(8, stepW * 0.64).toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="rgba(52, 120, 246, 0.35)" tabindex="0" data-predictai-tooltip="${escapeSvgText(tip)}"><title>${escapeSvgText(tip)}</title></rect>`;
      }).join("");

      const tempCoords = monthlyClimate.map((m, i) => {
        const t = Number(m.meanTempC ?? minTemp);
        const cx = padL + (i + 0.5) * stepW;
        const cy = padT + plotH - ((t - minTemp) / Math.max(1, maxTemp - minTemp)) * plotH;
        return { cx, cy, m, mLabel: m.monthLabel || m.label || `M${i + 1}` };
      });
      const tempPoly = tempCoords.map(c => `${c.cx.toFixed(1)},${c.cy.toFixed(1)}`).join(" ");

      return `<svg class="predictai-chart-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${escapeSvgText(title)}">
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#CBD5E1" stroke-width="1" />
        <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="#CBD5E1" stroke-width="1" />
        <text x="${padL - 6}" y="${padT + 8}" font-size="9.5" text-anchor="end" fill="#2563EB">${Math.round(maxRain)}mm</text>
        <text x="${w - padR + 6}" y="${padT + 8}" font-size="9.5" fill="#DC2626">${Math.round(maxTemp)}°C</text>
        <text x="${w - padR + 6}" y="${padT + plotH}" font-size="9.5" fill="#DC2626">${Math.round(minTemp)}°C</text>
        ${rainBars}
        <polyline class="predictai-line-anim" fill="none" stroke="#DC2626" stroke-width="2.2" points="${tempPoly}" />
        ${tempCoords.map(c => {
          const tip = `${c.mLabel} Mean Temp: ${c.m.meanTempC ?? "N/A"}°C · Humidity: ${c.m.meanHumidityPct ?? "N/A"}% · Rain: ${c.m.meanMonthlyPrecipMm ?? 0} mm`;
          return `<circle class="predictai-chart-pt" cx="${c.cx.toFixed(1)}" cy="${c.cy.toFixed(1)}" r="3.6" fill="#DC2626" stroke="#FFFFFF" stroke-width="1.2" tabindex="0" data-predictai-tooltip="${escapeSvgText(tip)}"><title>${escapeSvgText(tip)}</title></circle>
            <text x="${c.cx.toFixed(1)}" y="${h - 9}" font-size="9.5" text-anchor="middle" fill="#64748B">${escapeSvgText(c.mLabel)}</text>`;
        }).join("")}
      </svg>`;
    }

    if (Array.isArray(forecast14) && forecast14.length > 0) {
      return buildSvgTrendChart({
        historical: forecast14.map(d => ({ date: d.date, value: Number(d.tempMaxC ?? d.rhMeanPct ?? 0) })),
        forecasts: [],
        title,
        yUnit: "Max Temp (°C)"
      });
    }
    return `<div class="predictai-chart-empty" role="status">No weather or seasonal climate records available for this city yet.</div>`;
  }

  function buildSeasonalHeatmapHtml({ trends = [] } = {}) {
    if (!Array.isArray(trends) || trends.length === 0) {
      return `<div class="predictai-chart-empty" role="status">No surveillance records ingested for heatmap rendering yet.</div>`;
    }
    const monthlySeries = trends.filter(t => String(t.cadence || "").toLowerCase() === "monthly" && Array.isArray(t.historicalSeries || t.historical) && (t.historicalSeries || t.historical).length > 0);
    if (monthlySeries.length > 0) {
      const months = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"];
      const mLabels = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      const maxCases = Math.max(1, ...monthlySeries.flatMap(s => (s.historicalSeries || s.historical || []).map(p => Number(p.cases) || 0)));
      const rows = monthlySeries.slice(0, 6).map(s => {
        const seriesArr = s.historicalSeries || s.historical || [];
        const byMonth = new Map();
        seriesArr.forEach(p => {
          const mm = String(p.date || "").slice(5, 7);
          byMonth.set(mm, (byMonth.get(mm) || 0) + (Number(p.cases) || 0));
        });
        const cells = months.map((mm, idx) => {
          if (!byMonth.has(mm)) {
            return `<td class="predictai-heat-cell is-missing" title="${escapeSvgText(s.diseaseName)} · ${mLabels[idx]}: Unavailable">—</td>`;
          }
          const v = byMonth.get(mm);
          const alpha = Math.max(0.15, Math.min(0.92, v / maxCases));
          return `<td class="predictai-heat-cell" style="background:rgba(13, 148, 136, ${alpha.toFixed(2)});color:${alpha > 0.52 ? "#FFFFFF" : "#0F172A"};" title="${escapeSvgText(s.diseaseName)} (${escapeSvgText(s.district)}) · ${mLabels[idx]}: ${v} cases">${v}</td>`;
        }).join("");
        return `<tr><th>${escapeSvgText(s.diseaseName)}<br><small>${escapeSvgText(s.district)}</small></th>${cells}</tr>`;
      }).join("");
      return `<div class="predictai-table-wrap"><table class="predictai-heatmap-table"><thead><tr><th>Disease / District</th>${mLabels.map(l => `<th>${l}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`;
    }

    // Annual granularity fallback: display genuine Year x Disease/District matrix without inventing monthly cells
    const getSeries = t => (Array.isArray(t.historicalSeries) ? t.historicalSeries : (Array.isArray(t.historical) ? t.historical : []));
    const years = Array.from(new Set(trends.flatMap(t => getSeries(t).map(p => String(p.date || "").slice(0, 4))))).filter(Boolean).sort();
    const maxAnnual = Math.max(1, ...trends.flatMap(t => getSeries(t).map(p => Number(p.cases) || 0)));
    const rows = trends.slice(0, 8).map(t => {
      const byYr = new Map(getSeries(t).map(p => [String(p.date || "").slice(0, 4), Number(p.cases) || 0]));
      const cells = years.map(y => {
        if (!byYr.has(y)) {
          return `<td class="predictai-heat-cell is-missing" title="${escapeSvgText(t.diseaseName)} (${escapeSvgText(t.district)}) · ${y}: Unavailable">Unavailable</td>`;
        }
        const v = byYr.get(y);
        const alpha = Math.max(0.14, Math.min(0.92, v / maxAnnual));
        return `<td class="predictai-heat-cell" style="background:rgba(23, 63, 120, ${alpha.toFixed(2)});color:${alpha > 0.5 ? "#FFFFFF" : "#101B35"};" title="${escapeSvgText(t.diseaseName)} (${escapeSvgText(t.district)}) · ${y}: ${v} annual cases">${v}</td>`;
      }).join("");
      return `<tr><th>${escapeSvgText(t.diseaseName)}<br><small>${escapeSvgText(t.district)}</small></th>${cells}</tr>`;
    }).join("");

    return `<div class="predictai-state is-warning" style="margin-bottom:8px;"><strong>Annual Granularity Disclosure:</strong> Current ingested surveillance records are annual district totals (${escapeSvgText(years[0] || "2021")}–${escapeSvgText(years[years.length - 1] || "2025")}). CareSphere refuses to fabricate monthly/weekly values from annual totals; showing real Annual Surveillance Intensity below.</div>
      <div class="predictai-table-wrap"><table class="predictai-heatmap-table"><thead><tr><th>Disease / District (Annual)</th>${years.map(y => `<th>${escapeSvgText(y)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  return {
    parseCsv,
    validateDataset,
    buildSvgTrendChart,
    buildSvgComparisonChart,
    buildSvgWeatherClimateChart,
    buildSeasonalHeatmapHtml
  };
});
