/**
 * CareSphere PostgreSQL Database Seeder
 * Populates verified baseline data for Bengaluru (active node) and upcoming cities.
 * Uses idempotent upserts only; never drops, truncates, or resets existing records.
 */

require("dotenv").config();
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");

const prisma = new PrismaClient();

async function main() {
  console.log("🌱 [CareSphere Seed] Starting non-destructive PostgreSQL seeding...");

  // 1. Cities
  const cities = [
    { id: "bengaluru", name: "Bengaluru", state: "Karnataka", district: "Bengaluru Urban", status: "active", latitude: 12.9716, longitude: 77.5946 },
    { id: "mysuru", name: "Mysuru", state: "Karnataka", district: "Mysuru", status: "upcoming", latitude: 12.2958, longitude: 76.6394 },
    { id: "mumbai", name: "Mumbai", state: "Maharashtra", district: "Mumbai City", status: "upcoming", latitude: 19.0760, longitude: 72.8777 },
    { id: "delhi", name: "Delhi", state: "Delhi", district: "Central Delhi", status: "upcoming", latitude: 28.6139, longitude: 77.2090 },
    { id: "chennai", name: "Chennai", state: "Tamil Nadu", district: "Chennai", status: "upcoming", latitude: 13.0827, longitude: 80.2707 },
    { id: "hyderabad", name: "Hyderabad", state: "Telangana", district: "Hyderabad", status: "upcoming", latitude: 17.3850, longitude: 78.4867 }
  ];

  for (const city of cities) {
    await prisma.city.upsert({
      where: { id: city.id },
      update: city,
      create: city
    });
  }

  // 2. Bed Categories
  const bedCategories = [
    { code: "GENERAL", name: "General Bed", description: "Standard ward medical bed" },
    { code: "ICU", name: "Intensive Care Unit", description: "High-acuity critical care with ventilator" },
    { code: "EMERGENCY", name: "Emergency Observation", description: "Immediate acute trauma / triage bed" },
    { code: "PEDIATRIC", name: "Pediatric Bed", description: "Dedicated ward bed for children" },
    { code: "MATERNITY", name: "Maternity / Labor", description: "Obstetric & neonatal delivery bed" },
    { code: "ISOLATION", name: "Infection Isolation", description: "Negative pressure isolation unit" }
  ];

  const categoryMap = {};
  for (const cat of bedCategories) {
    const saved = await prisma.bedCategory.upsert({
      where: { code: cat.code },
      update: cat,
      create: cat
    });
    categoryMap[cat.code] = saved;
  }

  // 3. Specializations
  const specializationNames = [
    "Cardiology",
    "General Medicine",
    "Pediatrics",
    "Orthopedics",
    "Neurology",
    "Emergency Medicine"
  ];
  const specMap = {};
  for (const name of specializationNames) {
    const saved = await prisma.specialization.upsert({
      where: { name },
      update: { name },
      create: { name }
    });
    specMap[name] = saved;
  }

  // 4. Hospitals, Facilities, and Bed Availabilities
  const hospitals = [
    {
      id: "district-general",
      cityId: "bengaluru",
      name: "District General Hospital",
      hospitalType: "Government hospital",
      address: "Victoria Hospital Campus, Fort Road, Bengaluru - 560002",
      locationArea: "Central District, Bengaluru",
      phone: "+91 80 5550 0100",
      emergency24x7: true,
      distanceKm: 2.4,
      status: "Available",
      facilities: ["24x7 Emergency", "ICU", "Blood Bank", "Pharmacy", "Ambulance Bay", "Diagnostics"],
      beds: { GENERAL: [18, 50], ICU: [3, 12], EMERGENCY: [2, 6], PEDIATRIC: [4, 10], MATERNITY: [5, 12], ISOLATION: [1, 4] }
    },
    {
      id: "city-medical",
      cityId: "bengaluru",
      name: "City Medical Centre",
      hospitalType: "Public teaching hospital",
      address: "Malleswaram 18th Cross, Bengaluru - 560055",
      locationArea: "North District, Bengaluru",
      phone: "+91 80 5550 0200",
      emergency24x7: true,
      distanceKm: 5.1,
      status: "Limited",
      facilities: ["Specialist OPD", "ICU", "Blood Depot", "24x7 Pharmacy", "Diagnostics"],
      beds: { GENERAL: [9, 40], ICU: [2, 10], EMERGENCY: [1, 5], PEDIATRIC: [3, 8], MATERNITY: [2, 10], ISOLATION: [0, 3] }
    },
    {
      id: "community-care",
      cityId: "bengaluru",
      name: "Community Care Hospital",
      hospitalType: "Community health centre",
      address: "Indiranagar 100ft Road, Bengaluru - 560038",
      locationArea: "East District, Bengaluru",
      phone: "+91 80 5550 0300",
      emergency24x7: false,
      distanceKm: 7.8,
      status: "Available",
      facilities: ["General OPD", "Emergency First Aid", "Jan Aushadhi Kendra", "Diagnostics"],
      beds: { GENERAL: [22, 35], ICU: [0, 0], EMERGENCY: [2, 4], PEDIATRIC: [2, 6], MATERNITY: [3, 6], ISOLATION: [1, 2] }
    }
  ];

  for (const h of hospitals) {
    const { facilities, beds, ...hospitalData } = h;
    await prisma.hospital.upsert({
      where: { id: h.id },
      update: hospitalData,
      create: hospitalData
    });

    for (const facilityName of facilities) {
      await prisma.hospitalFacility.upsert({
        where: { hospitalId_name: { hospitalId: h.id, name: facilityName } },
        update: {},
        create: { hospitalId: h.id, name: facilityName }
      });
    }

    for (const [code, [avail, total]] of Object.entries(beds)) {
      const cat = categoryMap[code];
      await prisma.bedAvailability.upsert({
        where: { hospitalId_categoryId: { hospitalId: h.id, categoryId: cat.id } },
        update: { availableBeds: avail, totalCapacity: total, occupiedBeds: total - avail },
        create: { hospitalId: h.id, categoryId: cat.id, availableBeds: avail, totalCapacity: total, occupiedBeds: total - avail }
      });
    }
  }

  // 5. Baseline Users & Profiles
  const passwordHash = await bcrypt.hash("CareSphere@2026", 10);
  const seedUsers = [
    {
      id: "usr-patient-1",
      email: "patient@caresphere.gov.in",
      mobile: "+91 98450 12345",
      role: "PATIENT",
      profile: {
        fullName: "Aarav Mehta",
        gender: "Male",
        address: "42, 100ft Road, Indiranagar, Bengaluru",
        pinCode: "560038",
        preferredLanguage: "en"
      }
    },
    {
      id: "usr-doctor-1",
      email: "dr.priya@dgh.caresphere.gov.in",
      mobile: "+91 80 5550 0110",
      role: "DOCTOR",
      profile: {
        fullName: "Dr. Priya Sharma",
        gender: "Female",
        address: "Victoria Hospital Campus, Bengaluru",
        pinCode: "560002",
        preferredLanguage: "en"
      }
    },
    {
      id: "usr-staff-1",
      email: "staff@dgh.caresphere.gov.in",
      mobile: "+91 80 5550 0120",
      role: "HOSPITAL_STAFF",
      profile: {
        fullName: "Rajesh Kumar",
        gender: "Male",
        address: "Victoria Hospital Ward Admin, Bengaluru",
        pinCode: "560002",
        preferredLanguage: "en"
      }
    },
    {
      id: "usr-admin-1",
      email: "admin@caresphere.gov.in",
      mobile: "+91 80 2200 0001",
      role: "ADMINISTRATOR",
      profile: {
        fullName: "State Health Admin",
        gender: "Not specified",
        address: "Department of Health & Family Welfare, Bengaluru",
        pinCode: "560001",
        preferredLanguage: "en"
      }
    }
  ];

  const userIdByEmail = {};
  for (const u of seedUsers) {
    const saved = await prisma.user.upsert({
      where: { mobile: u.mobile },
      update: { email: u.email, passwordHash, role: u.role, cityId: "bengaluru", isVerified: true },
      create: { id: u.id, email: u.email, mobile: u.mobile, passwordHash, role: u.role, cityId: "bengaluru", isVerified: true }
    });
    userIdByEmail[u.email] = saved.id;

    await prisma.userProfile.upsert({
      where: { userId: saved.id },
      update: u.profile,
      create: { userId: saved.id, ...u.profile }
    });
  }

  // 6. Doctors
  const doctors = [
    {
      id: "dr-priya",
      userId: userIdByEmail["dr.priya@dgh.caresphere.gov.in"],
      hospitalId: "district-general",
      specializationId: specMap["Cardiology"].id,
      name: "Dr. Priya Sharma",
      qualification: "MBBS, MD (Med), DM (Cardiology)",
      department: "Cardiology & Cardiac Care",
      workingHours: "09:00 AM – 01:30 PM",
      distanceKm: 2.4,
      status: "Appointments available"
    },
    {
      id: "dr-kiran",
      userId: null,
      hospitalId: "city-medical",
      specializationId: specMap["General Medicine"].id,
      name: "Dr. Kiran Rao",
      qualification: "MBBS, MD (General Medicine)",
      department: "Internal Medicine & OPD",
      workingHours: "10:00 AM – 04:30 PM",
      distanceKm: 5.1,
      status: "Limited appointments"
    },
    {
      id: "dr-ananya",
      userId: null,
      hospitalId: "community-care",
      specializationId: specMap["Pediatrics"].id,
      name: "Dr. Ananya Iyer",
      qualification: "MBBS, DCH, DNB (Pediatrics)",
      department: "Pediatrics & Neonatal Care",
      workingHours: "02:00 PM – 06:00 PM",
      distanceKm: 7.8,
      status: "Availability confirmed"
    }
  ];

  for (const doc of doctors) {
    await prisma.doctor.upsert({
      where: { id: doc.id },
      update: doc,
      create: doc
    });
  }

  // 7. Blood Banks & Inventory
  const bloodBanks = [
    { id: "dgh-blood-bank", hospitalId: "district-general", cityId: "bengaluru", name: "District General Hospital Blood Bank", locationArea: "Central District, Bengaluru", address: "Victoria Hospital Campus, Bengaluru - 560002", phone: "+91 80 5550 0105", distanceKm: 2.4 },
    { id: "cmc-blood-bank", hospitalId: "city-medical", cityId: "bengaluru", name: "City Medical Centre Blood Bank", locationArea: "North District, Bengaluru", address: "Malleswaram 18th Cross, Bengaluru - 560055", phone: "+91 80 5550 0205", distanceKm: 5.1 },
    { id: "cch-blood-bank", hospitalId: "community-care", cityId: "bengaluru", name: "Community Care Hospital Blood Bank", locationArea: "East District, Bengaluru", address: "Indiranagar 100ft Road, Bengaluru - 560038", phone: "+91 80 5550 0305", distanceKm: 7.8 }
  ];

  for (const bank of bloodBanks) {
    await prisma.bloodBank.upsert({
      where: { id: bank.id },
      update: bank,
      create: bank
    });
  }

  const bloodItems = [
    { id: "bld-1", bloodBankId: "dgh-blood-bank", bloodGroup: "O_POSITIVE", availableUnits: 14, status: "AVAILABLE" },
    { id: "bld-2", bloodBankId: "cmc-blood-bank", bloodGroup: "A_POSITIVE", availableUnits: 3, status: "LIMITED" },
    { id: "bld-3", bloodBankId: "dgh-blood-bank", bloodGroup: "B_POSITIVE", availableUnits: 8, status: "AVAILABLE" },
    { id: "bld-4", bloodBankId: "cmc-blood-bank", bloodGroup: "AB_POSITIVE", availableUnits: 5, status: "AVAILABLE" },
    { id: "bld-5", bloodBankId: "cch-blood-bank", bloodGroup: "O_NEGATIVE", availableUnits: 1, status: "LIMITED" }
  ];

  for (const item of bloodItems) {
    await prisma.bloodInventory.upsert({
      where: { bloodBankId_bloodGroup: { bloodBankId: item.bloodBankId, bloodGroup: item.bloodGroup } },
      update: { availableUnits: item.availableUnits, status: item.status },
      create: item
    });
  }

  // 8. Medicines & Medicine Inventories
  const medicines = [
    { id: "paracetamol", name: "Paracetamol", genericName: "Acetaminophen", strength: "500 mg", dosageForm: "Tablet", category: "Analgesic" },
    { id: "metformin", name: "Metformin", genericName: "Metformin HCl", strength: "500 mg", dosageForm: "Tablet", category: "Antidiabetic" },
    { id: "amoxicillin", name: "Amoxicillin", genericName: "Amoxicillin Trihydrate", strength: "250 mg", dosageForm: "Capsule", category: "Antibiotic" },
    { id: "saline", name: "Normal saline IV", genericName: "Sodium Chloride 0.9%", strength: "0.9% · 500 ml", dosageForm: "IV Bottle", category: "IV Fluid" }
  ];

  for (const med of medicines) {
    await prisma.medicine.upsert({
      where: { id: med.id },
      update: med,
      create: med
    });
  }

  const medicineInventories = [
    { id: "med-inv-paracetamol", medicineId: "paracetamol", cityId: "bengaluru", providerName: "District General Hospital Pharmacy", providerType: "Hospital pharmacy", locationArea: "Central District, Bengaluru", distanceKm: 2.4, stockStatus: "AVAILABLE", quantityDescription: "128 tablets" },
    { id: "med-inv-metformin", medicineId: "metformin", cityId: "bengaluru", providerName: "Jan Aushadhi Kendra", providerType: "Government pharmacy", locationArea: "Central District, Bengaluru", distanceKm: 3.2, stockStatus: "LIMITED", quantityDescription: "12 strips" },
    { id: "med-inv-amoxicillin", medicineId: "amoxicillin", cityId: "bengaluru", providerName: "City Medical Centre Pharmacy", providerType: "Hospital pharmacy", locationArea: "North District, Bengaluru", distanceKm: 5.1, stockStatus: "UNAVAILABLE", quantityDescription: "Currently unavailable" },
    { id: "med-inv-saline", medicineId: "saline", cityId: "bengaluru", providerName: "Care Supply Network", providerType: "Authorized supplier", locationArea: "East District, Bengaluru", distanceKm: 6.7, stockStatus: "AVAILABLE", quantityDescription: "36 bottles" }
  ];

  for (const inv of medicineInventories) {
    await prisma.medicineInventory.upsert({
      where: { id: inv.id },
      update: inv,
      create: inv
    });
  }

  // 9. Ambulance Providers & Units
  const providers = [
    { id: "amb-prov-108", cityId: "bengaluru", name: "Karnataka 108 Emergency Network", phone: "+91 80 2200 1080", baseLocation: "Victoria Hospital Emergency Bay" },
    { id: "amb-prov-redcross", cityId: "bengaluru", name: "City Red Cross Rapid Response", phone: "+91 80 2200 4820", baseLocation: "Malleswaram Response Post" },
    { id: "amb-prov-metro", cityId: "bengaluru", name: "Metro Patient Transfer Logistics", phone: "+91 80 2200 9021", baseLocation: "Indiranagar Depot" }
  ];

  for (const prov of providers) {
    await prisma.ambulanceProvider.upsert({
      where: { id: prov.id },
      update: prov,
      create: prov
    });
  }

  const ambulances = [
    { id: "KA-01-AB-1234", providerId: "amb-prov-108", cityId: "bengaluru", type: "ADVANCED_LIFE_SUPPORT", distanceKm: 1.8, etaMinutes: 6, status: "AVAILABLE" },
    { id: "KA-01-XY-4820", providerId: "amb-prov-redcross", cityId: "bengaluru", type: "BASIC_LIFE_SUPPORT", distanceKm: 3.4, etaMinutes: 11, status: "ON_TRIP" },
    { id: "KA-02-CD-9021", providerId: "amb-prov-metro", cityId: "bengaluru", type: "PATIENT_TRANSPORT", distanceKm: 5.2, etaMinutes: 16, status: "OFFLINE" }
  ];

  for (const amb of ambulances) {
    await prisma.ambulance.upsert({
      where: { id: amb.id },
      update: amb,
      create: amb
    });
  }

  // 10. Patient Medical Vault Baseline for seed patient
  const patientUserId = userIdByEmail["patient@caresphere.gov.in"];
  await prisma.patientMedicalProfile.upsert({
    where: { userId: patientUserId },
    update: {
      bloodGroup: "O+",
      allergies: "Penicillin (Mild rash, hives)",
      chronicConditions: "Hypertension (Stage 1 · monitored)",
      emergencyContactName: "Anita Sharma (Spouse)",
      emergencyContactPhone: "+91 98450 12345"
    },
    create: {
      userId: patientUserId,
      bloodGroup: "O+",
      allergies: "Penicillin (Mild rash, hives)",
      chronicConditions: "Hypertension (Stage 1 · monitored)",
      emergencyContactName: "Anita Sharma (Spouse)",
      emergencyContactPhone: "+91 98450 12345"
    }
  });

  const seedRecords = [
    {
      id: "seed-diag-1",
      patientId: patientUserId,
      title: "Essential Hypertension",
      recordType: "DIAGNOSIS",
      facilityName: "City Medical Centre",
      doctorName: "Dr. Kiran Rao",
      recordDate: new Date("2024-05-15T09:00:00Z"),
      summary: "Stage 1 essential hypertension under routine outpatient management.",
      detailsJson: JSON.stringify({ displayDate: "May 2024", severity: "Mild" })
    },
    {
      id: "seed-diag-2",
      patientId: patientUserId,
      title: "Seasonal Bronchitis",
      recordType: "DIAGNOSIS",
      facilityName: "District General Hospital",
      doctorName: "Dr. Priya Sharma",
      recordDate: new Date("2026-01-12T10:30:00Z"),
      summary: "Resolved acute seasonal bronchitis.",
      detailsJson: JSON.stringify({ displayDate: "Jan 2026", severity: "Resolved" })
    },
    {
      id: "seed-lab-1",
      patientId: patientUserId,
      title: "Comprehensive Lipid Profile & Glucose",
      recordType: "LAB_REPORT",
      facilityName: "District General Diagnostics",
      doctorName: "Dr. Priya Sharma",
      recordDate: new Date("2026-10-12T08:30:00Z"),
      summary: "Total Chol: 192 mg/dL · HDL: 48 mg/dL · Fasting Glucose: 98 mg/dL",
      detailsJson: JSON.stringify({ badge: "Normal" })
    }
  ];

  for (const rec of seedRecords) {
    await prisma.medicalRecord.upsert({
      where: { id: rec.id },
      update: rec,
      create: rec
    });
  }

  const seedPrescriptions = [
    {
      id: "seed-rx-1",
      patientId: patientUserId,
      doctorId: "dr-kiran",
      medicationName: "Amlodipine",
      strength: "5 mg",
      form: "Oral Tablet",
      dosage: "1 tablet daily after breakfast",
      status: "Active",
      prescribedDate: new Date("2026-10-15T10:00:00Z")
    },
    {
      id: "seed-rx-2",
      patientId: patientUserId,
      doctorId: "dr-kiran",
      medicationName: "Paracetamol",
      strength: "650 mg",
      form: "Oral Tablet",
      dosage: "1 tablet SOS for headache / fever",
      status: "Active",
      prescribedDate: new Date("2026-10-15T10:00:00Z")
    }
  ];

  for (const rx of seedPrescriptions) {
    await prisma.prescription.upsert({
      where: { id: rx.id },
      update: rx,
      create: rx
    });
  }

  console.log("✅ [CareSphere Seed] PostgreSQL seeding completed safely.");
}

main()
  .catch(e => {
    console.error("❌ Seeding error:", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
