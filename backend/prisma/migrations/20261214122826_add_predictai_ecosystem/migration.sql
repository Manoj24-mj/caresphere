-- CreateEnum
CREATE TYPE "DiseaseCategory" AS ENUM ('VECTOR_BORNE', 'WATERBORNE', 'FOODBORNE', 'RESPIRATORY', 'COMMUNICABLE', 'ENDEMIC', 'VACCINE_PREVENTABLE', 'OTHER');

-- CreateEnum
CREATE TYPE "PredictDataTag" AS ENUM ('LIVE_DATA', 'HISTORICAL_DATA', 'PUBLIC_DATA', 'FORECAST', 'DEMONSTRATION_DATA');

-- CreateEnum
CREATE TYPE "PredictModuleType" AS ENUM ('DISEASE', 'BED', 'BLOOD', 'MEDICINE', 'HOSPITAL', 'STAFF');

-- CreateEnum
CREATE TYPE "PredictConsentScope" AS ENUM ('VAULT_PERSONALISATION', 'PAEDIATRIC_INTELLIGENCE');

-- CreateTable
CREATE TABLE "dependent_profiles" (
    "id" TEXT NOT NULL,
    "displayName" VARCHAR(120) NOT NULL,
    "dateOfBirth" TIMESTAMP(3) NOT NULL,
    "gender" VARCHAR(30),
    "cityId" TEXT,
    "bloodGroup" VARCHAR(10),
    "allergies" TEXT,
    "chronicConditions" TEXT,
    "gestationalWeeks" INTEGER,
    "birthWeightGrams" INTEGER,
    "neonatalNotes" TEXT,
    "feedingMode" VARCHAR(60),
    "immunizationJson" TEXT,
    "milestoneNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dependent_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "guardian_links" (
    "id" TEXT NOT NULL,
    "guardianUserId" TEXT NOT NULL,
    "dependentId" TEXT NOT NULL,
    "relationship" VARCHAR(50) NOT NULL,
    "verificationStatus" VARCHAR(40) NOT NULL DEFAULT 'SELF_ATTESTED',
    "guardianConsentGiven" BOOLEAN NOT NULL DEFAULT false,
    "consentGrantedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "guardian_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pediatric_growth_records" (
    "id" TEXT NOT NULL,
    "dependentId" TEXT NOT NULL,
    "measuredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "weightKg" DOUBLE PRECISION,
    "heightCm" DOUBLE PRECISION,
    "headCircumferenceCm" DOUBLE PRECISION,
    "weightForAgeZ" DOUBLE PRECISION,
    "heightForAgeZ" DOUBLE PRECISION,
    "notes" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pediatric_growth_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "predict_clinical_contexts" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "hasPriorCancerHistory" BOOLEAN NOT NULL DEFAULT false,
    "cancerHistoryDetails" VARCHAR(255),
    "inActiveCancerTreatment" BOOLEAN NOT NULL DEFAULT false,
    "documentedImmunosuppression" BOOLEAN NOT NULL DEFAULT false,
    "immuneStatusNotes" VARCHAR(255),
    "isPregnant" BOOLEAN NOT NULL DEFAULT false,
    "trimester" INTEGER,
    "activeMedicationsText" TEXT,
    "previousSurgeriesText" TEXT,
    "clinicianVerified" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "predict_clinical_contexts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient_symptom_check_ins" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "dependentId" TEXT,
    "feverCelsius" DOUBLE PRECISION,
    "symptomsJson" TEXT NOT NULL,
    "dangerSignsJson" TEXT,
    "durationDays" INTEGER,
    "notes" VARCHAR(500),
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patient_symptom_check_ins_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "predictai_consents" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "dependentId" TEXT,
    "scope" "PredictConsentScope" NOT NULL,
    "granted" BOOLEAN NOT NULL DEFAULT false,
    "consentVersion" VARCHAR(40) NOT NULL,
    "purposeSummary" VARCHAR(300) NOT NULL,
    "grantedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "predictai_consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "predict_dataset_sources" (
    "id" TEXT NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "module" "PredictModuleType" NOT NULL,
    "publisher" VARCHAR(180) NOT NULL,
    "sourceUrl" VARCHAR(500) NOT NULL,
    "licenseName" VARCHAR(150) NOT NULL,
    "geographicCoverage" VARCHAR(200) NOT NULL,
    "cadence" VARCHAR(50) NOT NULL,
    "dataTag" "PredictDataTag" NOT NULL DEFAULT 'PUBLIC_DATA',
    "startDate" TIMESTAMP(3),
    "endDate" TIMESTAMP(3),
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "sha256" VARCHAR(64),
    "qualityReportJson" TEXT,
    "limitationsNote" TEXT,
    "uploadedByUserId" TEXT,
    "ingestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "predict_dataset_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "weather_observations" (
    "id" TEXT NOT NULL,
    "cityId" TEXT NOT NULL,
    "state" VARCHAR(100) NOT NULL,
    "district" VARCHAR(100) NOT NULL,
    "observedDate" TIMESTAMP(3) NOT NULL,
    "tempMaxC" DOUBLE PRECISION,
    "tempMinC" DOUBLE PRECISION,
    "tempMeanC" DOUBLE PRECISION,
    "precipMm" DOUBLE PRECISION,
    "rhMeanPct" DOUBLE PRECISION,
    "dataTag" "PredictDataTag" NOT NULL DEFAULT 'HISTORICAL_DATA',
    "datasetSourceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "weather_observations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "disease_catalog" (
    "id" TEXT NOT NULL,
    "canonicalCode" VARCHAR(80) NOT NULL,
    "displayName" VARCHAR(150) NOT NULL,
    "category" "DiseaseCategory" NOT NULL DEFAULT 'COMMUNICABLE',
    "transmissionRoute" VARCHAR(120),
    "description" TEXT,
    "climateDriversJson" TEXT,
    "warningSignsJson" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "disease_catalog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "disease_surveillance_series" (
    "id" TEXT NOT NULL,
    "diseaseId" TEXT NOT NULL,
    "cityId" TEXT,
    "state" VARCHAR(100) NOT NULL,
    "district" VARCHAR(100) NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "cadence" VARCHAR(20) NOT NULL,
    "cases" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "deaths" DOUBLE PRECISION,
    "incidencePer100k" DOUBLE PRECISION,
    "dataTag" "PredictDataTag" NOT NULL DEFAULT 'PUBLIC_DATA',
    "datasetSourceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "disease_surveillance_series_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "resource_demand_series" (
    "id" TEXT NOT NULL,
    "module" "PredictModuleType" NOT NULL,
    "cityId" TEXT,
    "hospitalId" TEXT,
    "state" VARCHAR(100) NOT NULL,
    "district" VARCHAR(100) NOT NULL,
    "itemKey" VARCHAR(120) NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "cadence" VARCHAR(20) NOT NULL,
    "demandUnits" DOUBLE PRECISION NOT NULL,
    "usableStockUnits" DOUBLE PRECISION,
    "capacityUnits" DOUBLE PRECISION,
    "leadTimeDays" DOUBLE PRECISION,
    "dataTag" "PredictDataTag" NOT NULL DEFAULT 'HISTORICAL_DATA',
    "datasetSourceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "resource_demand_series_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "forecast_model_runs" (
    "id" TEXT NOT NULL,
    "module" "PredictModuleType" NOT NULL,
    "regionKey" VARCHAR(150) NOT NULL,
    "targetKey" VARCHAR(150) NOT NULL,
    "modelName" VARCHAR(100) NOT NULL,
    "baselineModel" VARCHAR(100) NOT NULL,
    "cadence" VARCHAR(20) NOT NULL,
    "status" VARCHAR(40) NOT NULL,
    "trainPoints" INTEGER NOT NULL DEFAULT 0,
    "holdoutPoints" INTEGER NOT NULL DEFAULT 0,
    "trainStart" TIMESTAMP(3),
    "trainEnd" TIMESTAMP(3),
    "testStart" TIMESTAMP(3),
    "testEnd" TIMESTAMP(3),
    "mae" DOUBLE PRECISION,
    "rmse" DOUBLE PRECISION,
    "mape" DOUBLE PRECISION,
    "mapeNote" VARCHAR(180),
    "baselineMae" DOUBLE PRECISION,
    "baselineRmse" DOUBLE PRECISION,
    "calibrationCoverage" DOUBLE PRECISION,
    "limitationsJson" TEXT,
    "datasetSourceId" TEXT,
    "evaluatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "forecast_model_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "forecast_outputs" (
    "id" TEXT NOT NULL,
    "modelRunId" TEXT NOT NULL,
    "targetDate" TIMESTAMP(3) NOT NULL,
    "horizonStep" INTEGER NOT NULL,
    "predictedValue" DOUBLE PRECISION NOT NULL,
    "lower80" DOUBLE PRECISION NOT NULL,
    "upper80" DOUBLE PRECISION NOT NULL,
    "baselineValue" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "forecast_outputs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "dependent_profiles_cityId_idx" ON "dependent_profiles"("cityId");

-- CreateIndex
CREATE INDEX "guardian_links_dependentId_idx" ON "guardian_links"("dependentId");

-- CreateIndex
CREATE UNIQUE INDEX "guardian_links_guardianUserId_dependentId_key" ON "guardian_links"("guardianUserId", "dependentId");

-- CreateIndex
CREATE INDEX "pediatric_growth_records_dependentId_measuredAt_idx" ON "pediatric_growth_records"("dependentId", "measuredAt");

-- CreateIndex
CREATE UNIQUE INDEX "predict_clinical_contexts_userId_key" ON "predict_clinical_contexts"("userId");

-- CreateIndex
CREATE INDEX "patient_symptom_check_ins_userId_checkedAt_idx" ON "patient_symptom_check_ins"("userId", "checkedAt");

-- CreateIndex
CREATE INDEX "patient_symptom_check_ins_dependentId_checkedAt_idx" ON "patient_symptom_check_ins"("dependentId", "checkedAt");

-- CreateIndex
CREATE INDEX "predictai_consents_userId_scope_idx" ON "predictai_consents"("userId", "scope");

-- CreateIndex
CREATE INDEX "predictai_consents_dependentId_scope_idx" ON "predictai_consents"("dependentId", "scope");

-- CreateIndex
CREATE INDEX "predict_dataset_sources_module_dataTag_idx" ON "predict_dataset_sources"("module", "dataTag");

-- CreateIndex
CREATE INDEX "weather_observations_state_district_observedDate_idx" ON "weather_observations"("state", "district", "observedDate");

-- CreateIndex
CREATE UNIQUE INDEX "weather_observations_cityId_observedDate_dataTag_key" ON "weather_observations"("cityId", "observedDate", "dataTag");

-- CreateIndex
CREATE UNIQUE INDEX "disease_catalog_canonicalCode_key" ON "disease_catalog"("canonicalCode");

-- CreateIndex
CREATE INDEX "disease_catalog_category_idx" ON "disease_catalog"("category");

-- CreateIndex
CREATE INDEX "disease_surveillance_series_cityId_periodStart_idx" ON "disease_surveillance_series"("cityId", "periodStart");

-- CreateIndex
CREATE INDEX "disease_surveillance_series_state_district_diseaseId_period_idx" ON "disease_surveillance_series"("state", "district", "diseaseId", "periodStart");

-- CreateIndex
CREATE UNIQUE INDEX "disease_surveillance_series_diseaseId_state_district_period_key" ON "disease_surveillance_series"("diseaseId", "state", "district", "periodStart", "cadence", "dataTag");

-- CreateIndex
CREATE INDEX "resource_demand_series_module_cityId_itemKey_periodStart_idx" ON "resource_demand_series"("module", "cityId", "itemKey", "periodStart");

-- CreateIndex
CREATE UNIQUE INDEX "resource_demand_series_module_state_district_itemKey_period_key" ON "resource_demand_series"("module", "state", "district", "itemKey", "periodStart", "cadence", "dataTag");

-- CreateIndex
CREATE INDEX "forecast_model_runs_module_regionKey_targetKey_evaluatedAt_idx" ON "forecast_model_runs"("module", "regionKey", "targetKey", "evaluatedAt");

-- CreateIndex
CREATE INDEX "forecast_outputs_modelRunId_horizonStep_idx" ON "forecast_outputs"("modelRunId", "horizonStep");

-- CreateIndex
CREATE UNIQUE INDEX "forecast_outputs_modelRunId_targetDate_key" ON "forecast_outputs"("modelRunId", "targetDate");

-- AddForeignKey
ALTER TABLE "dependent_profiles" ADD CONSTRAINT "dependent_profiles_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guardian_links" ADD CONSTRAINT "guardian_links_guardianUserId_fkey" FOREIGN KEY ("guardianUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guardian_links" ADD CONSTRAINT "guardian_links_dependentId_fkey" FOREIGN KEY ("dependentId") REFERENCES "dependent_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pediatric_growth_records" ADD CONSTRAINT "pediatric_growth_records_dependentId_fkey" FOREIGN KEY ("dependentId") REFERENCES "dependent_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "predict_clinical_contexts" ADD CONSTRAINT "predict_clinical_contexts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_symptom_check_ins" ADD CONSTRAINT "patient_symptom_check_ins_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_symptom_check_ins" ADD CONSTRAINT "patient_symptom_check_ins_dependentId_fkey" FOREIGN KEY ("dependentId") REFERENCES "dependent_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "predictai_consents" ADD CONSTRAINT "predictai_consents_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "predictai_consents" ADD CONSTRAINT "predictai_consents_dependentId_fkey" FOREIGN KEY ("dependentId") REFERENCES "dependent_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "predict_dataset_sources" ADD CONSTRAINT "predict_dataset_sources_uploadedByUserId_fkey" FOREIGN KEY ("uploadedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "weather_observations" ADD CONSTRAINT "weather_observations_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "weather_observations" ADD CONSTRAINT "weather_observations_datasetSourceId_fkey" FOREIGN KEY ("datasetSourceId") REFERENCES "predict_dataset_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "disease_surveillance_series" ADD CONSTRAINT "disease_surveillance_series_diseaseId_fkey" FOREIGN KEY ("diseaseId") REFERENCES "disease_catalog"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "disease_surveillance_series" ADD CONSTRAINT "disease_surveillance_series_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "disease_surveillance_series" ADD CONSTRAINT "disease_surveillance_series_datasetSourceId_fkey" FOREIGN KEY ("datasetSourceId") REFERENCES "predict_dataset_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resource_demand_series" ADD CONSTRAINT "resource_demand_series_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resource_demand_series" ADD CONSTRAINT "resource_demand_series_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resource_demand_series" ADD CONSTRAINT "resource_demand_series_datasetSourceId_fkey" FOREIGN KEY ("datasetSourceId") REFERENCES "predict_dataset_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "forecast_model_runs" ADD CONSTRAINT "forecast_model_runs_datasetSourceId_fkey" FOREIGN KEY ("datasetSourceId") REFERENCES "predict_dataset_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "forecast_outputs" ADD CONSTRAINT "forecast_outputs_modelRunId_fkey" FOREIGN KEY ("modelRunId") REFERENCES "forecast_model_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
