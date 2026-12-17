const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

describe("CareSphere Frontend API Client", () => {
  // Mock browser window environment
  const mockSessionStorage = new Map();
  const mockLocalStorage = new Map();
  global.window = {};
  global.sessionStorage = {
    getItem: (k) => mockSessionStorage.get(k) || null,
    setItem: (k, v) => mockSessionStorage.set(k, String(v)),
    removeItem: (k) => mockSessionStorage.delete(k)
  };
  global.localStorage = {
    getItem: (k) => mockLocalStorage.get(k) || null,
    setItem: (k, v) => mockLocalStorage.set(k, String(v)),
    removeItem: (k) => mockLocalStorage.delete(k)
  };
  global.CustomEvent = class {
    constructor(name, opts) {
      this.name = name;
      this.detail = opts?.detail;
    }
  };
  global.window.dispatchEvent = () => true;
  global.window.addEventListener = () => {};

  // Load module
  require("./caresphere-api.js");
  const api = global.window.CareSphereAPI;

  test("API client exports as a global window.CareSphereAPI object", () => {
    assert.ok(api);
    assert.equal(typeof api.checkHealth, "function");
    assert.equal(typeof api.request, "function");
  });

  test("Exposes methods for all 7 Core Healthcare Services", () => {
    // 1. Hospital Availability
    assert.equal(typeof api.getHospitals, "function");
    assert.equal(typeof api.getHospitalById, "function");

    // 2. Bed Availability
    assert.equal(typeof api.getBeds, "function");
    assert.equal(typeof api.updateBeds, "function");

    // 3. Doctor Availability
    assert.equal(typeof api.getDoctors, "function");

    // 4. Blood Availability
    assert.equal(typeof api.getBloodInventory, "function");
    assert.equal(typeof api.updateBloodStock, "function");

    // 5. Medicine Availability
    assert.equal(typeof api.getMedicines, "function");
    assert.equal(typeof api.updateMedicineStock, "function");

    // 6. Ambulance Services
    assert.equal(typeof api.getAmbulances, "function");
    assert.equal(typeof api.requestAmbulance, "function");
    assert.equal(typeof api.getAmbulanceTracking, "function");

    // 7. Medical Records Management
    assert.equal(typeof api.getMyMedicalRecords, "function");
    assert.equal(typeof api.generateDoctorAccessPass, "function");
    assert.equal(typeof api.revokeDoctorAccessPass, "function");
    assert.equal(typeof api.listMedicalDocuments, "function");
    assert.equal(typeof api.uploadMedicalDocument, "function");
    assert.equal(typeof api.downloadMedicalDocument, "function");
    assert.equal(typeof api.deleteMedicalDocument, "function");
  });

  test("Token session storage management functions correctly", () => {
    api.clearSession();
    assert.equal(api.getToken(), null);

    api.setToken("mock-jwt-token-12345");
    assert.equal(api.getToken(), "mock-jwt-token-12345");

    api.clearSession();
    assert.equal(api.getToken(), null);
  });

  test("Gracefully handles offline network failures without throwing uncaught exceptions", async () => {
    // Mock fetch to simulate server connection refused
    global.fetch = async () => {
      throw new Error("ECONNREFUSED 127.0.0.1:5000");
    };

    const res = await api.getHospitals("bengaluru");
    assert.equal(res.success, false);
    assert.equal(res.offline, true);
    assert.ok(res.error.includes("ECONNREFUSED"));
  });

  test("GET /api/hospitals successfully retrieves and parses hospital records", async () => {
    global.fetch = async (url) => {
      assert.ok(url.includes("/api/hospitals?city=bengaluru&query=Victoria"));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Found 1 hospital in bengaluru.",
          data: [
            {
              id: "district-general",
              cityId: "bengaluru",
              name: "District General Hospital",
              hospitalType: "Government hospital",
              address: "Victoria Hospital Campus, Fort Road, Bengaluru - 560002",
              locationArea: "Central District, Bengaluru",
              distanceKm: 2.4,
              status: "Available",
              facilities: ["24x7 Emergency", "ICU"],
              beds: { General: [18, 50], ICU: [3, 12] }
            }
          ]
        })
      };
    };

    const res = await api.getHospitals("bengaluru", { query: "Victoria" });
    assert.equal(res.success, true);
    assert.equal(res.data.length, 1);
    assert.equal(res.data[0].id, "district-general");
    assert.equal(res.data[0].name, "District General Hospital");
  });

  test("GET /api/beds successfully retrieves categorized bed inventory", async () => {
    global.fetch = async (url) => {
      assert.ok(url.includes("/api/beds?city=bengaluru&type=ICU"));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Retrieved bed records",
          data: [
            {
              hospitalId: "district-general",
              hospitalName: "District General Hospital",
              category: "ICU",
              available: 3,
              total: 12,
              status: "Available"
            }
          ]
        })
      };
    };

    const res = await api.getBeds("bengaluru", { type: "ICU" });
    assert.equal(res.success, true);
    assert.equal(res.data.length, 1);
    assert.equal(res.data[0].category, "ICU");
    assert.equal(res.data[0].available, 3);
  });

  test("Handles empty API responses for upcoming or unonboarded cities", async () => {
    global.fetch = async (url) => {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Found 0 hospitals in mysuru.",
          data: []
        })
      };
    };

    const res = await api.getHospitals("mysuru");
    assert.equal(res.success, true);
    assert.deepEqual(res.data, []);
  });

  test("Handles non-200 server errors cleanly with error description", async () => {
    global.fetch = async () => {
      return {
        ok: false,
        status: 500,
        json: async () => ({
          success: false,
          error: "Internal database query failure"
        })
      };
    };

    const res = await api.getHospitals("bengaluru");
    assert.equal(res.success, false);
    assert.equal(res.status, 500);
    assert.equal(res.error, "Internal database query failure");
  });

  test("GET /api/doctors successfully retrieves and parses doctor records", async () => {
    global.fetch = async (url) => {
      assert.ok(url.includes("/api/doctors?city=bengaluru"));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Found 3 doctors in bengaluru.",
          data: [
            {
              id: "dr-priya",
              cityId: "bengaluru",
              hospitalId: "district-general",
              name: "Dr. Priya Sharma",
              specialty: "Cardiology",
              qualification: "MBBS, MD (Med), DM (Cardiology)",
              department: "Cardiology & Cardiac Care",
              workingHours: "09:00 AM – 01:30 PM",
              distanceKm: 2.4,
              status: "Appointments available"
            }
          ]
        })
      };
    };

    const res = await api.getDoctors("bengaluru");
    assert.equal(res.success, true);
    assert.equal(res.data.length, 1);
    assert.equal(res.data[0].id, "dr-priya");
    assert.equal(res.data[0].name, "Dr. Priya Sharma");
    assert.equal(res.data[0].specialty, "Cardiology");
  });

  test("GET /api/doctors supports specialty filtering and query search parameters", async () => {
    global.fetch = async (url) => {
      assert.ok(url.includes("/api/doctors?city=bengaluru&specialty=Cardiology&query=Priya"));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Found 1 doctors in bengaluru.",
          data: [
            {
              id: "dr-priya",
              cityId: "bengaluru",
              hospitalId: "district-general",
              name: "Dr. Priya Sharma",
              specialty: "Cardiology",
              qualification: "MBBS, MD (Med), DM (Cardiology)",
              department: "Cardiology & Cardiac Care",
              workingHours: "09:00 AM – 01:30 PM",
              distanceKm: 2.4,
              status: "Appointments available"
            }
          ]
        })
      };
    };

    const res = await api.getDoctors("bengaluru", { specialty: "Cardiology", query: "Priya" });
    assert.equal(res.success, true);
    assert.equal(res.data.length, 1);
    assert.equal(res.data[0].specialty, "Cardiology");
  });

  test("GET /api/doctors handles empty results for unonboarded cities", async () => {
    global.fetch = async (url) => {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Found 0 doctors in hubballi.",
          data: []
        })
      };
    };

    const res = await api.getDoctors("hubballi");
    assert.equal(res.success, true);
    assert.deepEqual(res.data, []);
  });

  test("GET /api/doctors handles backend offline network failure gracefully", async () => {
    global.fetch = async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5000");
    };

    const res = await api.getDoctors("bengaluru");
    assert.equal(res.success, false);
    assert.equal(res.offline, true);
    assert.ok(res.error.includes("ECONNREFUSED"));
  });

  test("GET /api/doctors handles 500 server error cleanly", async () => {
    global.fetch = async () => {
      return {
        ok: false,
        status: 500,
        json: async () => ({
          success: false,
          error: "Doctor directory service temporary failure"
        })
      };
    };

    const res = await api.getDoctors("bengaluru");
    assert.equal(res.success, false);
    assert.equal(res.status, 500);
    assert.equal(res.error, "Doctor directory service temporary failure");
  });

  test("GET /api/blood-inventory successfully retrieves and parses blood stock listings", async () => {
    global.fetch = async (url) => {
      assert.ok(url.includes("/api/blood-inventory?city=bengaluru"));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Retrieved 5 blood stock listings in bengaluru.",
          data: [
            {
              id: "bld-1",
              group: "O+",
              cityId: "bengaluru",
              facility: "District General Hospital Blood Bank",
              location: "Central District, Bengaluru",
              phone: "+91 80 5550 0105",
              units: 14,
              status: "Available",
              updated: "12 minutes ago",
              compatible: ["O+", "A+", "B+", "AB+"]
            }
          ]
        })
      };
    };

    const res = await api.getBloodInventory("bengaluru");
    assert.equal(res.success, true);
    assert.equal(res.data.length, 1);
    assert.equal(res.data[0].group, "O+");
    assert.equal(res.data[0].units, 14);
    assert.equal(res.data[0].facility, "District General Hospital Blood Bank");
  });

  test("GET /api/blood-inventory filters by blood group", async () => {
    global.fetch = async (url) => {
      assert.ok(url.includes("group=A%2B") || url.includes("group=A+"));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Retrieved 1 blood stock listings in bengaluru.",
          data: [
            {
              id: "bld-2",
              group: "A+",
              cityId: "bengaluru",
              facility: "City Medical Centre Blood Bank",
              location: "North District, Bengaluru",
              phone: "+91 80 5550 0205",
              units: 3,
              status: "Limited",
              updated: "25 minutes ago",
              compatible: ["A+", "AB+"]
            }
          ]
        })
      };
    };

    const res = await api.getBloodInventory("bengaluru", "A+");
    assert.equal(res.success, true);
    assert.equal(res.data.length, 1);
    assert.equal(res.data[0].group, "A+");
    assert.equal(res.data[0].units, 3);
  });

  test("GET /api/blood-inventory handles empty results for unonboarded cities", async () => {
    global.fetch = async (url) => {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Retrieved 0 blood stock listings in mangaluru.",
          data: []
        })
      };
    };

    const res = await api.getBloodInventory("mangaluru");
    assert.equal(res.success, true);
    assert.deepEqual(res.data, []);
  });

  test("GET /api/blood-inventory handles backend offline network failure gracefully", async () => {
    global.fetch = async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5000");
    };

    const res = await api.getBloodInventory("bengaluru");
    assert.equal(res.success, false);
    assert.equal(res.offline, true);
    assert.ok(res.error.includes("ECONNREFUSED"));
  });

  test("GET /api/blood-inventory handles 500 server error cleanly", async () => {
    global.fetch = async () => {
      return {
        ok: false,
        status: 500,
        json: async () => ({
          success: false,
          error: "Blood inventory service temporary failure"
        })
      };
    };

    const res = await api.getBloodInventory("bengaluru");
    assert.equal(res.success, false);
    assert.equal(res.status, 500);
    assert.equal(res.error, "Blood inventory service temporary failure");
  });

  test("GET /api/medicines successfully retrieves and parses medicine inventory", async () => {
    global.fetch = async (url) => {
      assert.ok(url.includes("/api/medicines?city=bengaluru"));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Found 4 medicines in bengaluru.",
          data: [
            {
              id: "med-paracetamol",
              cityId: "bengaluru",
              name: "Paracetamol",
              strength: "650 mg",
              dosageForm: "Tablet",
              availability: "Available",
              quantity: "140 strips",
              provider: "District General Hospital Pharmacy",
              providerType: "Hospital pharmacy",
              location: "District General Hospital, Central Wing",
              distanceKm: 2.4,
              updated: "10 mins ago"
            }
          ]
        })
      };
    };

    const res = await api.getMedicines("bengaluru");
    assert.equal(res.success, true);
    assert.equal(res.data.length, 1);
    assert.equal(res.data[0].id, "med-paracetamol");
    assert.equal(res.data[0].name, "Paracetamol");
    assert.equal(res.data[0].strength, "650 mg");
    assert.equal(res.data[0].availability, "Available");
    assert.equal(res.data[0].provider, "District General Hospital Pharmacy");
  });

  test("GET /api/medicines supports query search and provider filtering", async () => {
    global.fetch = async (url) => {
      assert.ok(url.includes("query=Amoxicillin"));
      assert.ok(url.includes("providerType=Retail+pharmacy") || url.includes("providerType=Retail%20pharmacy"));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Found 1 medicines in bengaluru.",
          data: [
            {
              id: "med-amoxicillin",
              cityId: "bengaluru",
              name: "Amoxicillin",
              strength: "500 mg",
              dosageForm: "Capsule",
              availability: "Available",
              quantity: "60 strips",
              provider: "Jan Aushadhi Kendra - Indiranagar",
              providerType: "Retail pharmacy",
              location: "Indiranagar 100ft Road, Bengaluru",
              distanceKm: 3.8,
              updated: "25 mins ago"
            }
          ]
        })
      };
    };

    const res = await api.getMedicines("bengaluru", { query: "Amoxicillin", providerType: "Retail pharmacy" });
    assert.equal(res.success, true);
    assert.equal(res.data.length, 1);
    assert.equal(res.data[0].name, "Amoxicillin");
    assert.equal(res.data[0].providerType, "Retail pharmacy");
  });

  test("GET /api/medicines handles empty results for unonboarded cities", async () => {
    global.fetch = async (url) => {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Found 0 medicines in mangaluru.",
          data: []
        })
      };
    };

    const res = await api.getMedicines("mangaluru");
    assert.equal(res.success, true);
    assert.deepEqual(res.data, []);
  });

  test("GET /api/medicines handles backend offline network failure gracefully", async () => {
    global.fetch = async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5000");
    };

    const res = await api.getMedicines("bengaluru");
    assert.equal(res.success, false);
    assert.equal(res.offline, true);
    assert.ok(res.error.includes("ECONNREFUSED"));
  });

  test("GET /api/medicines handles 500 server error cleanly", async () => {
    global.fetch = async () => {
      return {
        ok: false,
        status: 500,
        json: async () => ({
          success: false,
          error: "Medicine inventory service temporary failure"
        })
      };
    };

    const res = await api.getMedicines("bengaluru");
    assert.equal(res.success, false);
    assert.equal(res.status, 500);
    assert.equal(res.error, "Medicine inventory service temporary failure");
  });

  /* =================================================================
   * 6. AMBULANCE SERVICES & EMERGENCY DISPATCH TESTS (PHASE 7)
   * ================================================================= */
  test("GET /api/ambulances successfully retrieves and parses ambulance fleet records", async () => {
    global.fetch = async (url) => {
      assert.ok(url.includes("/api/ambulances?city=bengaluru"));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Retrieved 3 ambulance units in bengaluru.",
          data: [
            {
              id: "KA-01-AB-1234",
              cityId: "bengaluru",
              provider: "Karnataka 108 Emergency Network",
              phone: "+91 80 2200 1080",
              type: "ADVANCED_LIFE_SUPPORT",
              distanceKm: 1.8,
              etaMinutes: 6,
              status: "AVAILABLE"
            }
          ]
        })
      };
    };

    const res = await api.getAmbulances("bengaluru");
    assert.equal(res.success, true);
    assert.equal(res.data.length, 1);
    assert.equal(res.data[0].id, "KA-01-AB-1234");
    assert.equal(res.data[0].provider, "Karnataka 108 Emergency Network");
    assert.equal(res.data[0].type, "ADVANCED_LIFE_SUPPORT");
    assert.equal(res.data[0].distanceKm, 1.8);
    assert.equal(res.data[0].etaMinutes, 6);
    assert.equal(res.data[0].status, "AVAILABLE");
  });

  test("GET /api/ambulances supports city and type filtering", async () => {
    global.fetch = async (url) => {
      assert.ok(url.includes("city=bengaluru"));
      assert.ok(url.includes("type=ADVANCED_LIFE_SUPPORT"));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Retrieved 1 ambulance units in bengaluru.",
          data: [
            {
              id: "KA-01-AB-1234",
              cityId: "bengaluru",
              provider: "Karnataka 108 Emergency Network",
              phone: "+91 80 2200 1080",
              type: "ADVANCED_LIFE_SUPPORT",
              distanceKm: 1.8,
              etaMinutes: 6,
              status: "AVAILABLE"
            }
          ]
        })
      };
    };

    const res = await api.getAmbulances("bengaluru", { type: "ADVANCED_LIFE_SUPPORT" });
    assert.equal(res.success, true);
    assert.equal(res.data.length, 1);
    assert.equal(res.data[0].type, "ADVANCED_LIFE_SUPPORT");
  });

  test("GET /api/ambulances supports availability status filtering", async () => {
    global.fetch = async (url) => {
      assert.ok(url.includes("status=AVAILABLE"));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Retrieved 1 available ambulance units.",
          data: [
            {
              id: "KA-01-AB-1234",
              cityId: "bengaluru",
              provider: "Karnataka 108 Emergency Network",
              phone: "+91 80 2200 1080",
              type: "ADVANCED_LIFE_SUPPORT",
              distanceKm: 1.8,
              etaMinutes: 6,
              status: "AVAILABLE"
            }
          ]
        })
      };
    };

    const res = await api.getAmbulances("bengaluru", { status: "AVAILABLE" });
    assert.equal(res.success, true);
    assert.equal(res.data[0].status, "AVAILABLE");
  });

  test("GET /api/ambulances handles empty fleet response for unonboarded cities", async () => {
    global.fetch = async (url) => {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Retrieved 0 ambulance units in shivamogga.",
          data: []
        })
      };
    };

    const res = await api.getAmbulances("shivamogga");
    assert.equal(res.success, true);
    assert.deepEqual(res.data, []);
  });

  test("GET /api/ambulances handles backend offline network failure gracefully", async () => {
    global.fetch = async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5000");
    };

    const res = await api.getAmbulances("bengaluru");
    assert.equal(res.success, false);
    assert.equal(res.offline, true);
    assert.ok(res.error.includes("ECONNREFUSED"));
  });

  test("GET /api/ambulances handles 500 server error cleanly", async () => {
    global.fetch = async () => {
      return {
        ok: false,
        status: 500,
        json: async () => ({
          success: false,
          error: "Ambulance dispatch fleet registry failure"
        })
      };
    };

    const res = await api.getAmbulances("bengaluru");
    assert.equal(res.success, false);
    assert.equal(res.status, 500);
    assert.equal(res.error, "Ambulance dispatch fleet registry failure");
  });

  test("POST /api/ambulance-requests successfully submits emergency dispatch request", async () => {
    let capturedBody = null;
    let capturedMethod = null;

    global.fetch = async (url, options) => {
      assert.ok(url.includes("/api/ambulance-requests"));
      capturedMethod = options.method;
      capturedBody = JSON.parse(options.body);

      return {
        ok: true,
        status: 201,
        json: async () => ({
          success: true,
          message: "Emergency ambulance dispatch order transmitted to response fleet.",
          data: {
            id: "disp-1795098988235",
            patientName: capturedBody.patientName,
            pickup: capturedBody.pickup,
            emergencyType: capturedBody.emergencyType,
            contact: capturedBody.contact,
            destination: capturedBody.destination,
            ambulance: {
              id: "KA-01-AB-1234",
              provider: "Karnataka 108 Emergency Network",
              phone: "+91 80 2200 1080",
              type: "ADVANCED_LIFE_SUPPORT",
              etaMinutes: 6
            },
            status: "DISPATCHED",
            requestedAt: new Date().toISOString()
          }
        })
      };
    };

    const dispatchPayload = {
      pickup: "Indiranagar 100ft Road, Bengaluru",
      emergencyType: "Cardiac / chest pain",
      destination: "District General Hospital",
      patientName: "Rahul Verma",
      contact: "+91 98450 12345",
      notes: "Severe chest pressure, conscious"
    };

    const res = await api.requestAmbulance(dispatchPayload);
    assert.equal(capturedMethod, "POST");
    assert.equal(capturedBody.pickup, "Indiranagar 100ft Road, Bengaluru");
    assert.equal(res.success, true);
    assert.equal(res.status, 201);
    assert.equal(res.data.id, "disp-1795098988235");
    assert.equal(res.data.status, "DISPATCHED");
    assert.equal(res.data.ambulance.id, "KA-01-AB-1234");
    assert.equal(res.data.ambulance.etaMinutes, 6);
  });

  test("POST /api/ambulance-requests handles validation failure (400) for missing required fields", async () => {
    global.fetch = async () => {
      return {
        ok: false,
        status: 400,
        json: async () => ({
          success: false,
          error: "pickup address and contact phone number are required."
        })
      };
    };

    const res = await api.requestAmbulance({ pickup: "", contact: "" });
    assert.equal(res.success, false);
    assert.equal(res.status, 400);
    assert.equal(res.error, "pickup address and contact phone number are required.");
  });

  test("POST /api/ambulance-requests handles network offline failure without false confirmation", async () => {
    global.fetch = async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5000");
    };

    const res = await api.requestAmbulance({
      pickup: "Central Bengaluru",
      contact: "+91 98450 00000"
    });

    assert.equal(res.success, false);
    assert.equal(res.offline, true);
    assert.ok(res.error.includes("ECONNREFUSED"));
  });

  test("GET /api/ambulance-requests/:id/tracking retrieves active dispatch tracking status", async () => {
    global.fetch = async (url) => {
      assert.ok(url.includes("/api/ambulance-requests/disp-1795098988235/tracking"));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Active dispatch tracking status retrieved.",
          data: {
            id: "disp-1795098988235",
            status: "DISPATCHED",
            ambulance: {
              id: "KA-01-AB-1234",
              provider: "Karnataka 108 Emergency Network",
              etaMinutes: 4
            }
          }
        })
      };
    };

    const res = await api.getAmbulanceTracking("disp-1795098988235");
    assert.equal(res.success, true);
    assert.equal(res.data.id, "disp-1795098988235");
    assert.equal(res.data.status, "DISPATCHED");
    assert.equal(res.data.ambulance.etaMinutes, 4);
  });

  /* =================================================================
   * 7. MEDICAL RECORDS MANAGEMENT TESTS (PHASE 8)
   * ================================================================= */
  test("GET /api/medical-records/me successfully retrieves authenticated health vault with bearer token", async () => {
    let capturedUrl = "";
    let capturedHeaders = {};

    api.setToken("pat-vault-token-xyz");

    global.fetch = async (url, options) => {
      capturedUrl = url;
      capturedHeaders = options.headers || {};
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Patient health record vault retrieved.",
          data: {
            profile: {
              bloodGroup: "O+",
              allergies: ["Penicillin", "Sulfa Drugs"],
              chronicConditions: ["Hypertension (Stage 1)"],
              emergencyContactName: "Anita Sharma",
              emergencyContactPhone: "+91 98450 12345"
            },
            diagnoses: [
              {
                id: "diag-1",
                condition: "Essential (primary) hypertension",
                diagnosedDate: "15 Jan 2026",
                severity: "Mild",
                doctor: "Dr. Priya Nair",
                facility: "Victoria Hospital"
              }
            ],
            prescriptions: [
              {
                id: "rx-1",
                date: "15 Jan 2026",
                medication: "Telmisartan",
                form: "Tablet",
                dosage: "40 mg once daily",
                doctor: "Dr. Priya Nair",
                facility: "Victoria Hospital",
                status: "ACTIVE"
              }
            ],
            labReports: [
              {
                id: "lab-1",
                date: "12 Jan 2026",
                title: "Comprehensive Metabolic Panel (CMP)",
                lab: "Victoria Central Diagnostic Lab",
                resultSummary: "Blood urea & creatinine normal. eGFR > 90.",
                badge: "Normal"
              }
            ],
            documents: [
              {
                id: "doc-1",
                name: "ECG Baseline Tracing.pdf",
                category: "Diagnostic Scan",
                date: "10 Jan 2026",
                size: "1.2 MB",
                access: "Encrypted"
              }
            ],
            accessPass: {
              code: "729401",
              expiresAt: new Date(Date.now() + 15 * 60000).toISOString(),
              active: true
            }
          }
        })
      };
    };

    const res = await api.getMyMedicalRecords();
    assert.ok(capturedUrl.includes("/api/medical-records/me"));
    assert.equal(capturedHeaders["Authorization"], "Bearer pat-vault-token-xyz");
    assert.equal(res.success, true);
    assert.equal(res.status, 200);
    assert.equal(res.data.profile.bloodGroup, "O+");
    assert.equal(res.data.diagnoses.length, 1);
    assert.equal(res.data.diagnoses[0].condition, "Essential (primary) hypertension");
    assert.equal(res.data.prescriptions.length, 1);
    assert.equal(res.data.prescriptions[0].medication, "Telmisartan");
    assert.equal(res.data.labReports.length, 1);
    assert.equal(res.data.documents.length, 1);
    assert.equal(res.data.documents[0].name, "ECG Baseline Tracing.pdf");
    assert.ok(res.data.accessPass.active);
  });

  test("GET /api/medical-records/me handles empty medical records for new patient user", async () => {
    api.setToken("pat-empty-user-token");

    global.fetch = async () => {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Patient health record vault retrieved.",
          data: {
            profile: {
              bloodGroup: "Unknown",
              allergies: [],
              chronicConditions: [],
              emergencyContactName: "Not specified",
              emergencyContactPhone: "Not specified"
            },
            diagnoses: [],
            prescriptions: [],
            labReports: [],
            documents: [],
            accessPass: null
          }
        })
      };
    };

    const res = await api.getMyMedicalRecords();
    assert.equal(res.success, true);
    assert.equal(res.data.diagnoses.length, 0);
    assert.equal(res.data.prescriptions.length, 0);
    assert.equal(res.data.labReports.length, 0);
    assert.equal(res.data.documents.length, 0);
    assert.equal(res.data.accessPass, null);
  });

  test("GET /api/medical-records/me handles 401 Unauthorized when auth token is missing or invalid", async () => {
    api.clearSession();

    global.fetch = async () => {
      return {
        ok: false,
        status: 401,
        json: async () => ({
          success: false,
          error: "Authorization token required. Please sign in to view your health records."
        })
      };
    };

    const res = await api.getMyMedicalRecords();
    assert.equal(res.success, false);
    assert.equal(res.status, 401);
    assert.ok(res.error.includes("Authorization token required"));
  });

  test("GET /api/medical-records/me handles 403 Forbidden when user role is not authorized", async () => {
    api.setToken("guest-token");

    global.fetch = async () => {
      return {
        ok: false,
        status: 403,
        json: async () => ({
          success: false,
          error: "Access forbidden. Role 'GUEST' is not authorized to access health records vault."
        })
      };
    };

    const res = await api.getMyMedicalRecords();
    assert.equal(res.success, false);
    assert.equal(res.status, 403);
    assert.ok(res.error.includes("Access forbidden"));
  });

  test("GET /api/medical-records/me handles offline network connection error gracefully", async () => {
    api.setToken("pat-vault-token-xyz");

    global.fetch = async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5000");
    };

    const res = await api.getMyMedicalRecords();
    assert.equal(res.success, false);
    assert.equal(res.offline, true);
    assert.ok(res.error.includes("ECONNREFUSED"));
  });

  test("GET /api/medical-records/me handles 500 internal server error cleanly", async () => {
    api.setToken("pat-vault-token-xyz");

    global.fetch = async () => {
      return {
        ok: false,
        status: 500,
        json: async () => ({
          success: false,
          error: "Internal medical records vault decryption failure."
        })
      };
    };

    const res = await api.getMyMedicalRecords();
    assert.equal(res.success, false);
    assert.equal(res.status, 500);
    assert.ok(res.error.includes("vault decryption failure"));
  });

  test("POST /api/medical-records/documents uploads multipart FormData binary file without forcing JSON content-type", async () => {
    api.setToken("pat-vault-token-xyz");
    let capturedMethod = "";
    let capturedBody = null;
    let capturedHeaders = null;

    global.fetch = async (url, options) => {
      assert.ok(url.includes("/api/medical-records/documents"));
      capturedMethod = options.method;
      capturedBody = options.body;
      capturedHeaders = options.headers;

      return {
        ok: true,
        status: 201,
        json: async () => ({
          success: true,
          message: "Medical document uploaded and registered in your health vault.",
          data: {
            id: "doc-1795123456789",
            name: capturedBody.get("title"),
            category: capturedBody.get("category"),
            date: "02 Dec 2026",
            size: "1 KB",
            access: "Protected"
          }
        })
      };
    };

    const samplePdfBlob = new Blob(["%PDF-1.4\n%CareSphere test"], { type: "application/pdf" });
    const res = await api.uploadMedicalDocument(samplePdfBlob, "Blood Report Dec 2026.pdf", "Lab Report");
    assert.equal(capturedMethod, "POST");
    assert.ok(capturedBody instanceof FormData);
    assert.equal(capturedHeaders["Content-Type"], undefined);
    assert.equal(capturedBody.get("title"), "Blood Report Dec 2026.pdf");
    assert.equal(capturedBody.get("category"), "Lab Report");
    assert.equal(res.success, true);
    assert.equal(res.status, 201);
    assert.equal(res.data.name, "Blood Report Dec 2026.pdf");
    assert.equal(res.data.category, "Lab Report");
  });

  test("POST /api/medical-records/documents rejects upload cleanly when file is missing", async () => {
    api.setToken("pat-vault-token-xyz");

    const res = await api.uploadMedicalDocument(null, "Missing File Report.pdf", "Lab Report");
    assert.equal(res.success, false);
    assert.equal(res.status, 400);
    assert.match(res.error, /valid file/i);
  });

  test("GET /api/medical-records/documents/:id/download and DELETE /api/medical-records/documents/:id work with Bearer token", async () => {
    api.setToken("pat-vault-token-xyz");

    global.fetch = async (url, options) => {
      assert.ok(url.includes("/api/medical-records/documents/doc-999/download"));
      assert.equal(options.headers["Authorization"], "Bearer pat-vault-token-xyz");
      return {
        ok: true,
        status: 200,
        headers: new Map([
          ["content-type", "application/pdf"],
          ["content-disposition", 'attachment; filename="report.pdf"']
        ]),
        blob: async () => new Blob(["%PDF-1.4\n"], { type: "application/pdf" })
      };
    };

    const dlRes = await api.downloadMedicalDocument("doc-999");
    assert.equal(dlRes.success, true);
    assert.equal(dlRes.filename, "report.pdf");
    assert.ok(dlRes.blob);

    global.fetch = async (url, options) => {
      assert.ok(url.includes("/api/medical-records/documents/doc-999"));
      assert.equal(options.method, "DELETE");
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { id: "doc-999" } })
      };
    };

    const delRes = await api.deleteMedicalDocument("doc-999");
    assert.equal(delRes.success, true);
    assert.equal(delRes.data.id, "doc-999");
  });

  test("POST /api/medical-records/access-pass/generate generates temporary doctor access pass", async () => {
    api.setToken("pat-vault-token-xyz");
    let capturedMethod = "";

    global.fetch = async (url, options) => {
      assert.ok(url.includes("/api/medical-records/access-pass/generate"));
      capturedMethod = options.method;

      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Temporary doctor access pass generated (valid 15 minutes).",
          data: {
            passCode: "839201",
            expiresAt: new Date(Date.now() + 15 * 60000).toISOString(),
            durationMinutes: 15
          }
        })
      };
    };

    const res = await api.generateDoctorAccessPass();
    assert.equal(capturedMethod, "POST");
    assert.equal(res.success, true);
    assert.equal(res.status, 200);
    assert.equal(res.data.passCode, "839201");
    assert.equal(res.data.durationMinutes, 15);
  });

  test("POST /api/medical-records/access-pass/revoke revokes active doctor access pass", async () => {
    api.setToken("pat-vault-token-xyz");
    let capturedMethod = "";
    let capturedBody = null;

    global.fetch = async (url, options) => {
      assert.ok(url.includes("/api/medical-records/access-pass/revoke"));
      capturedMethod = options.method;
      capturedBody = JSON.parse(options.body);

      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Doctor access pass revoked successfully.",
          data: {
            accessPass: null
          }
        })
      };
    };

    const res = await api.revokeDoctorAccessPass("839201");
    assert.equal(capturedMethod, "POST");
    assert.equal(capturedBody.passId, "839201");
    assert.equal(res.success, true);
    assert.equal(res.status, 200);
    assert.equal(res.data.accessPass, null);
  });

  test("Session storage clearSession() wipes authentication token preventing unauthorized access or leakage", () => {
    api.setToken("test-bearer-token-vault-999");
    assert.equal(api.getToken(), "test-bearer-token-vault-999");
    assert.equal(global.localStorage.getItem("caresphere_jwt_token"), null, "Token must never be stored in long-term localStorage");

    api.clearSession();
    assert.equal(api.getToken(), null);
  });

  /* =================================================================
   * 8. PATIENT AUTHENTICATION & LOGOUT CLIENT TESTS (PHASE 12)
   * ================================================================= */
  test("POST /api/auth/login stores token and user strictly in sessionStorage and handles invalid 401", async () => {
    api.clearSession();
    let capturedBody = null;

    global.fetch = async (url, options) => {
      assert.ok(url.includes("/api/auth/login"));
      capturedBody = JSON.parse(options.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: "Login successful.",
          data: {
            token: "jwt-patient-session-123",
            user: {
              id: "usr-patient-1",
              mobile: "+91 98450 12345",
              role: "PATIENT",
              profile: { fullName: "Aarav Mehta" }
            }
          }
        })
      };
    };

    const res = await api.login("patient@caresphere.gov.in", "CareSphere@2026");
    assert.equal(capturedBody.identifier, "patient@caresphere.gov.in");
    assert.equal(res.success, true);
    assert.equal(api.getToken(), "jwt-patient-session-123");
    assert.equal(api.getUser().role, "PATIENT");
    assert.equal(global.localStorage.getItem("caresphere_jwt_token"), null);

    // Invalid credentials must not store any token
    api.clearSession();
    global.fetch = async () => ({
      ok: false,
      status: 401,
      json: async () => ({ success: false, message: "Invalid credentials." })
    });

    const badRes = await api.login("patient@caresphere.gov.in", "wrong");
    assert.equal(badRes.success, false);
    assert.equal(badRes.status, 401);
    assert.equal(api.getToken(), null);
  });

  test("POST /api/auth/register strips privileged role fields and handles duplicate 409 safely", async () => {
    api.clearSession();
    let capturedBody = null;

    global.fetch = async (url, options) => {
      assert.ok(url.includes("/api/auth/register"));
      capturedBody = JSON.parse(options.body);
      return {
        ok: true,
        status: 201,
        json: async () => ({
          success: true,
          message: "Account successfully created.",
          data: {
            token: "jwt-new-patient-456",
            user: { id: "usr-new", role: "PATIENT", profile: { fullName: "Citizen User" } }
          }
        })
      };
    };

    const res = await api.register({
      fullName: "Citizen User",
      mobile: "+91 99000 11111",
      password: "Password123!",
      address: "Bengaluru",
      role: "ADMINISTRATOR"
    });
    assert.equal(res.success, true);
    assert.equal(capturedBody.role, undefined, "Client must never forward role during public registration");
    assert.equal(api.getUser().role, "PATIENT");

    // Duplicate registration 409 must not issue token
    api.clearSession();
    global.fetch = async () => ({
      ok: false,
      status: 409,
      json: async () => ({ success: false, message: "A user with this mobile number or email already exists." })
    });

    const dupRes = await api.register({
      fullName: "Dup User",
      mobile: "+91 99000 11111",
      password: "Password123!",
      address: "Bengaluru"
    });
    assert.equal(dupRes.success, false);
    assert.equal(dupRes.status, 409);
    assert.equal(api.getToken(), null);
  });

  test("POST /api/auth/logout and GET /api/auth/me manage session verification and cleanup", async () => {
    api.setToken("jwt-verify-789");
    api.setUser({ id: "usr-patient-1", role: "PATIENT" });

    let calledUrl = "";
    global.fetch = async (url, options) => {
      calledUrl = url;
      assert.equal(options.headers["Authorization"], "Bearer jwt-verify-789");
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { id: "usr-patient-1", role: "PATIENT" } })
      };
    };

    const meRes = await api.getMe();
    assert.ok(calledUrl.includes("/api/auth/me"));
    assert.equal(meRes.success, true);

    let logoutCalled = false;
    global.fetch = async (url, options) => {
      if (url.includes("/api/auth/logout")) {
        logoutCalled = options.method === "POST";
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    };

    await api.logout();
    assert.equal(logoutCalled, true);
    assert.equal(api.getToken(), null);
    assert.equal(api.getUser(), null);
  });

  test("GET /api/users/me, PATCH /api/users/me, and PATCH /api/users/me/password manage profile and settings", async () => {
    api.setToken("jwt-profile-123");
    api.setUser({ id: "usr-patient-1", role: "PATIENT", profile: { fullName: "Old Name", preferredLanguage: "en" } });

    let getCalled = false;
    global.fetch = async (url, options) => {
      if (url.endsWith("/api/users/me") && (!options.method || options.method === "GET")) {
        getCalled = true;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              id: "usr-patient-1",
              role: "PATIENT",
              email: "patient@caresphere.gov.in",
              profile: { fullName: "Aarav Mehta", preferredLanguage: "hi" }
            }
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({ success: false }) };
    };

    const getRes = await api.getMyProfile();
    assert.equal(getCalled, true);
    assert.equal(getRes.success, true);
    assert.equal(api.getUser().profile.fullName, "Aarav Mehta");

    let capturedUpdateBody = null;
    global.fetch = async (url, options) => {
      assert.ok(url.endsWith("/api/users/me"));
      assert.equal(options.method, "PATCH");
      capturedUpdateBody = JSON.parse(options.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            id: "usr-patient-1",
            role: "PATIENT",
            email: capturedUpdateBody.email,
            profile: { fullName: capturedUpdateBody.fullName, preferredLanguage: capturedUpdateBody.preferredLanguage }
          }
        })
      };
    };

    const updRes = await api.updateMyProfile({
      fullName: "Aarav Updated",
      email: "updated@caresphere.gov.in",
      preferredLanguage: "kn",
      role: "ADMINISTRATOR",
      userId: "usr-other",
      id: "usr-other"
    });
    assert.equal(updRes.success, true);
    assert.equal(capturedUpdateBody.role, undefined);
    assert.equal(capturedUpdateBody.userId, undefined);
    assert.equal(capturedUpdateBody.id, undefined);
    assert.equal(api.getUser().profile.fullName, "Aarav Updated");
    assert.equal(api.getUser().profile.preferredLanguage, "kn");

    let capturedPassUrl = "";
    let capturedPassBody = null;
    global.fetch = async (url, options) => {
      capturedPassUrl = url;
      assert.equal(options.method, "PATCH");
      capturedPassBody = JSON.parse(options.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { passwordUpdated: true } })
      };
    };

    const passRes = await api.changePassword("OldPass123!", "NewPass456!");
    assert.ok(capturedPassUrl.endsWith("/api/users/me/password"));
    assert.equal(capturedPassBody.currentPassword, "OldPass123!");
    assert.equal(capturedPassBody.newPassword, "NewPass456!");
    assert.equal(passRes.success, true);

    api.clearSession();
  });

  test("Phase 15 Privacy, Consent Grants, History & Scoped Ambulance Tracking methods", async () => {
    api.setToken("test-token-p15");
    api.setUser({ id: "usr-p15", role: "PATIENT" });

    let capturedTrackHeaders = null;
    global.fetch = async (url, options) => {
      if (url.endsWith("/ambulance-requests/AMB-REQ-1/tracking")) {
        capturedTrackHeaders = options.headers;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { id: "AMB-REQ-1", status: "DISPATCHED", accessScope: "AUTHORIZED" }
          })
        };
      }
      if (url.endsWith("/medical-records/access-grants")) {
        return { ok: true, status: 200, json: async () => ({ success: true, data: { clinicianPasses: [{ id: "g1", scope: "READ_VAULT" }], emergencyGrants: [] } }) };
      }
      if (url.endsWith("/medical-records/access-grants/g1/revoke")) {
        assert.equal(options.method, "POST");
        return { ok: true, status: 200, json: async () => ({ success: true, data: { revoked: true } }) };
      }
      if (url.endsWith("/medical-records/access-history")) {
        return { ok: true, status: 200, json: async () => ({ success: true, data: [{ action: "ACCESS_PASS_GENERATED" }] }) };
      }
      if (url.endsWith("/privacy/policy")) {
        return { ok: true, status: 200, json: async () => ({ success: true, data: { version: "2026-12-05-v1", sections: [] } }) };
      }
      if (url.endsWith("/users/me/privacy-ack")) {
        assert.equal(options.method, "POST");
        const body = JSON.parse(options.body);
        assert.equal(body.version, "2026-12-05-v1");
        return { ok: true, status: 200, json: async () => ({ success: true, data: { privacyPolicyVersion: body.version } }) };
      }
      return { ok: false, status: 404, json: async () => ({ success: false }) };
    };

    const trackRes = await api.getAmbulanceTracking("AMB-REQ-1", "tok-abc-123");
    assert.equal(trackRes.success, true);
    assert.equal(capturedTrackHeaders["X-Tracking-Token"], "tok-abc-123");

    const grantsRes = await api.getAccessGrants();
    assert.equal(grantsRes.success, true);
    assert.equal(grantsRes.data.clinicianPasses[0].id, "g1");

    const revRes = await api.revokeAccessGrant("g1");
    assert.equal(revRes.success, true);

    const histRes = await api.getAccessHistory();
    assert.equal(histRes.success, true);
    assert.equal(histRes.data[0].action, "ACCESS_PASS_GENERATED");

    const polRes = await api.getPrivacyPolicy();
    assert.equal(polRes.success, true);
    assert.equal(polRes.data.version, "2026-12-05-v1");

    const ackRes = await api.acknowledgePrivacyPolicy("2026-12-05-v1");
    assert.equal(ackRes.success, true);
    assert.equal(ackRes.data.privacyPolicyVersion, "2026-12-05-v1");

    let capturedChatPayload = null;
    global.fetch = async (url, options) => {
      assert.ok(url.endsWith("/api/chat"));
      assert.equal(options.method, "POST");
      capturedChatPayload = JSON.parse(options.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: { intent: "beds", suggestedRoute: "beds", reply: "18 General beds available." }
        })
      };
    };

    const chatRes = await api.sendChatQuery({ message: "ICU beds?", quickAction: "beds", cityId: "bengaluru" });
    assert.equal(chatRes.success, true);
    assert.equal(capturedChatPayload.cityId, "bengaluru");
    assert.equal(chatRes.data.suggestedRoute, "beds");

    api.clearSession();
  });

  test("Appointment booking & listing methods (bookAppointment, getMyAppointments)", async () => {
    api.setToken("test-token-appt");
    api.setUser({ id: "usr-appt", role: "PATIENT" });

    let capturedBooking = null;
    global.fetch = async (url, options) => {
      if (url.endsWith("/api/appointments")) {
        assert.equal(options.method, "POST");
        assert.equal(options.headers.Authorization, "Bearer test-token-appt");
        capturedBooking = JSON.parse(options.body);
        if (capturedBooking.timeSlot === "DUPLICATE") {
          return {
            ok: false,
            status: 409,
            json: async () => ({ success: false, message: "Duplicate active appointment slot." })
          };
        }
        return {
          ok: true,
          status: 201,
          json: async () => ({
            success: true,
            data: { id: "appt-1", doctorId: capturedBooking.doctorId, status: "CONFIRMED" }
          })
        };
      }
      if (url.endsWith("/api/appointments/my")) {
        assert.equal(options.method || "GET", "GET");
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [{ id: "appt-1", doctorId: "doc-1" }] })
        };
      }
      return { ok: false, status: 404, json: async () => ({ success: false }) };
    };

    const okBook = await api.bookAppointment({ doctorId: "doc-1", appointmentDate: "2027-01-15", timeSlot: "10:00 AM - 10:30 AM" });
    assert.equal(okBook.success, true);
    assert.equal(capturedBooking.doctorId, "doc-1");

    const dupBook = await api.bookAppointment({ doctorId: "doc-1", appointmentDate: "2027-01-15", timeSlot: "DUPLICATE" });
    assert.equal(dupBook.success, false);
    assert.equal(dupBook.status, 409);

    const listRes = await api.getMyAppointments();
    assert.equal(listRes.success, true);
    assert.equal(listRes.data[0].id, "appt-1");

    api.clearSession();
  });

  test("resolveDefaultApiUrl selects localhost:5000 in dev and same-origin /api on deployed HTTPS hosts", () => {
    assert.equal(
      api.resolveDefaultApiUrl({ location: { protocol: "http:", hostname: "127.0.0.1", port: "5500", origin: "http://127.0.0.1:5500" } }),
      "http://localhost:5000/api"
    );
    assert.equal(
      api.resolveDefaultApiUrl({ location: { protocol: "https:", hostname: "caresphere.gov.in", port: "", origin: "https://caresphere.gov.in" } }),
      "https://caresphere.gov.in/api"
    );
    assert.equal(
      api.resolveDefaultApiUrl({ CARESPHERE_API_URL: "https://api.caresphere.gov.in/api/" }),
      "https://api.caresphere.gov.in/api"
    );
    assert.equal(
      api.resolveDefaultApiUrl({
        document: { querySelector: () => ({ getAttribute: () => "https://meta.caresphere.gov.in/api/" }) },
        location: { protocol: "https:", hostname: "caresphere.gov.in", origin: "https://caresphere.gov.in" }
      }),
      "https://meta.caresphere.gov.in/api"
    );
    // Reject unsafe schemes & untrusted cross-origin sessionStorage overrides on deployed hosts
    assert.equal(
      api.resolveDefaultApiUrl({
        CARESPHERE_API_URL: "javascript:alert(1)",
        sessionStorage: { getItem: () => "https://evil-attacker.example/api" },
        location: { protocol: "https:", hostname: "caresphere.gov.in", origin: "https://caresphere.gov.in" }
      }),
      "https://caresphere.gov.in/api"
    );
    assert.equal(
      api.resolveDefaultApiUrl({
        CARESPHERE_API_URL: "file:///etc/passwd",
        sessionStorage: { getItem: () => "https://caresphere.gov.in/v2/api" },
        location: { protocol: "https:", hostname: "caresphere.gov.in", origin: "https://caresphere.gov.in" }
      }),
      "https://caresphere.gov.in/v2/api"
    );
  });

  test("Exposes integration readiness and HMS sync client methods cleanly", async () => {
    assert.equal(typeof api.getIntegrationStatus, "function");
    assert.equal(typeof api.triggerHmsSync, "function");

    const calls = [];
    const originalFetch = global.fetch;
    global.fetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: { overallStatus: "INTEGRATION_IMPLEMENTATION_COMPLETE_EXTERNAL_ACTIVATION_PENDING" }
        })
      };
    };

    try {
      const statusRes = await api.getIntegrationStatus({ verify: true });
      assert.equal(statusRes.success, true);
      assert.ok(calls[0].url.endsWith("/integrations/status?verify=true"));

      const syncRes = await api.triggerHmsSync({ citySlug: "bengaluru" });
      assert.equal(syncRes.success, true);
      assert.ok(calls[1].url.endsWith("/integrations/hms/sync"));
      assert.equal(calls[1].opts.method, "POST");

      const verifyRes = await api.verifyIntegrations();
      assert.equal(verifyRes.success, true);
      assert.ok(calls[2].url.endsWith("/integrations/verify"));
      assert.equal(calls[2].opts.method, "POST");
    } finally {
      global.fetch = originalFetch;
    }
  });

  test("Shared auth state synchronizes immediately on login, register (token vs requiresSignIn), restoreSession, expiry, and logout", async () => {
    api.clearSession();
    const events = [];
    const unsubscribe = api.onAuthChange((state, reason) => {
      events.push({ authenticated: state.authenticated, reason, role: state.role, userId: state.user?.id || null });
    });

    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    const validJwt = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ id: "pat-1", role: "PATIENT", exp: futureExp })).toString("base64url")}.sig`;
    const expiredJwt = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ id: "pat-1", role: "PATIENT", exp: 1000 })).toString("base64url")}.sig`;

    const originalFetch = global.fetch;
    try {
      // 1. Login immediately sets authenticated:true and notifies subscribers without reload
      global.fetch = async (url) => {
        if (url.endsWith("/auth/login")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: { token: validJwt, user: { id: "pat-1", role: "PATIENT", mobile: "+919800000001", profile: { fullName: "Manoj N C" } } }
            })
          };
        }
        if (url.endsWith("/auth/logout")) {
          return { ok: true, status: 200, json: async () => ({ success: true }) };
        }
        if (url.endsWith("/auth/me")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: { id: "pat-1", role: "PATIENT", mobile: "+919800000001", profile: { fullName: "Manoj N C" } }
            })
          };
        }
        return { ok: false, status: 404, json: async () => ({ message: "Not found" }) };
      };

      const loginRes = await api.login("+919800000001", "StrongPass#1");
      assert.equal(loginRes.success, true);
      assert.equal(loginRes.authenticated, true);
      assert.equal(api.isAuthenticated(), true);
      assert.equal(api.getAuthState().user.id, "pat-1");
      assert.equal(events.at(-1).reason, "login");
      assert.equal(events.at(-1).authenticated, true);

      // 2. Reload restoreSession() verifies session from sessionStorage against /auth/me
      const restoreRes = await api.restoreSession();
      assert.equal(restoreRes.authenticated, true);
      assert.equal(restoreRes.verified, true);
      assert.equal(events.at(-1).reason, "restored");

      // 3. Logout immediately clears authenticated state & storage
      await api.logout();
      assert.equal(api.isAuthenticated(), false);
      assert.equal(api.getToken(), null);
      assert.equal(events.at(-1).reason, "logout");
      assert.equal(events.at(-1).authenticated, false);

      // 4. Register WITHOUT token must NOT fake authentication (directs user to sign in)
      global.fetch = async () => ({
        ok: true,
        status: 201,
        json: async () => ({ success: true, data: { user: { id: "pat-2", role: "PATIENT" } } })
      });
      const regNoToken = await api.register({ fullName: "Test", mobile: "+919800000002", password: "Password1", address: "BLR" });
      assert.equal(regNoToken.success, true);
      assert.equal(regNoToken.authenticated, false);
      assert.equal(regNoToken.requiresSignIn, true);
      assert.equal(api.isAuthenticated(), false);

      // 5. Locally expired JWT is rejected immediately on getToken / restoreSession
      api.setSession(expiredJwt, { id: "pat-1", role: "PATIENT" }, "seed-expired");
      assert.equal(api.getToken(), null, "Expired JWT must never be treated as active session");
      const expiredRestore = await api.restoreSession();
      assert.equal(expiredRestore.authenticated, false);
      assert.equal(api.isAuthenticated(), false);

      // 6. Server 401 during protected request automatically clears stale session
      api.setSession(validJwt, { id: "pat-1", role: "PATIENT" }, "seed-valid");
      global.fetch = async () => ({
        ok: false,
        status: 401,
        json: async () => ({ message: "Token revoked or expired" })
      });
      const vaultRes = await api.getMyMedicalRecords();
      assert.equal(vaultRes.status, 401);
      assert.equal(api.isAuthenticated(), false, "401 must immediately clear stale client session");
    } finally {
      unsubscribe();
      global.fetch = originalFetch;
      api.clearSession();
    }
  });

  test("Health Vault, Profile & Settings auth guards, and Patient Review Profile UI render cleanly without concatenation or overflow", () => {
    const html = fs.readFileSync(path.resolve(__dirname, "../index.html"), "utf8");
    const themeCss = fs.readFileSync(path.resolve(__dirname, "./caresphere-theme.css"), "utf8");

    // 1. Health Vault & Profile reactive auth checks never mark signed-in patients as Sign In Required
    assert.ok(html.includes("window.CareSphereAPI.onAuthChange"));
    assert.ok(html.includes("Patient Session Active"));
    assert.ok(!html.includes("apiResourceState.records.source === \"api\" ? `🔒 Private Citizen Health Vault · Encrypted & Node Synchronized` : isRestrictedNonPatient ? `🔒 Health Vault Restricted · Patient Ownership Enforced` : `🔒 Private Citizen Health Vault · Sign In Required`"));

    // 2. Onboarding registration submits to backend /auth/register via CareSphereAPI.register and prevents double submits
    assert.ok(html.includes("await window.CareSphereAPI.register("));
    assert.ok(html.includes("if (!form || wizard.submitting) return;"));
    assert.ok(html.includes("sanitizeDraftValues("));

    // 3. Review Profile CSS includes proper grid spacing, word wrap, and responsive 1-column mobile layout
    assert.ok(html.includes(".review-section {"));
    assert.ok(html.includes(".review-values {"));
    assert.ok(html.includes("overflow-wrap: anywhere"));
    assert.ok(html.includes(".review-values { grid-template-columns: 1fr; }"));
    assert.ok(themeCss.includes("html[data-theme=\"dark\"] .review-section"));

    // 4. Verify index.html inline script compiles cleanly AND execute live Review Profile helpers in sandboxed VM
    const normalizedHtml = html.replace(/\r\n/g, "\n");
    const lastScriptStart = normalizedHtml.lastIndexOf("<script>");
    const lastScriptEnd = normalizedHtml.lastIndexOf("</script>");
    assert.ok(lastScriptStart !== -1 && lastScriptEnd > lastScriptStart);
    const inlineScriptCode = normalizedHtml.slice(lastScriptStart + "<script>".length, lastScriptEnd);
    assert.doesNotThrow(() => new vm.Script(inlineScriptCode), "Main index.html inline script must be syntactically valid");

    const sliceBlock = (src, startMarker, endMarker) => {
      const i1 = src.indexOf(startMarker);
      const i2 = src.indexOf(endMarker, i1);
      assert.ok(i1 !== -1 && i2 > i1, `Missing marker ${startMarker} -> ${endMarker}`);
      return src.slice(i1, i2);
    };
    const escapeFnCode = sliceBlock(normalizedHtml, "function escapeHtml(value)", "function openRolePicker()");
    const ageFnCode = sliceBlock(normalizedHtml, "function ageFromDate(value)", "function fieldsForStep(");
    const reviewFnCode = sliceBlock(normalizedHtml, "function formatReviewDate(value)", "function renderConsent()");

    const sandbox = {
      wizard: {
        role: "patient",
        step: 6,
        values: {
          fullName: "Manoj N C",
          dateOfBirth: "1998-08-15",
          gender: "Male",
          language: "Kannada",
          mobile: "+91 98450 12345",
          email: "manoj@example.com",
          state: "Karnataka",
          district: "Bengaluru Urban",
          city: "Bengaluru",
          pinCode: "560001",
          address: "Indiranagar 100ft Road",
          password: "SuperSecretPassword#1",
          bloodGroup: "Unknown",
          hasConditions: "No",
          agreeTerms: true,
          agreeServices: true,
          emergencyName: undefined,
          allergies: ""
        }
      },
      roleDescriptions: { patient: "Patient / Citizen" }
    };
    vm.createContext(sandbox);
    vm.runInContext(`${escapeFnCode}\n${ageFnCode}\n${reviewFnCode}`, sandbox);

    const htmlOut = sandbox.reviewMarkup();
    // Separate readable label & value elements (not concatenated "Full namemanoj n c")
    assert.ok(htmlOut.includes('<span class="review-label">Full name</span><strong class="review-text">Manoj N C</strong>'));
    // All 6 required section cards present
    for (const heading of ["Personal Information", "Contact Information", "Location", "Emergency Contact", "Optional Medical Information", "Account Details"]) {
      assert.ok(htmlOut.includes(`<h3 class="review-section-title">${heading}</h3>`), `Missing section card: ${heading}`);
    }
    // Edit buttons link to exact steps without losing wizard state
    assert.ok(htmlOut.includes('data-edit-step="0"'));
    assert.ok(htmlOut.includes('data-edit-step="1"'));
    assert.ok(htmlOut.includes('data-edit-step="2"'));
    assert.ok(htmlOut.includes('data-edit-step="3"'));
    assert.ok(htmlOut.includes('data-edit-step="4"'));
    // Formatted date + age cleanly rendered
    assert.ok(htmlOut.includes("15 Aug 1998"));
    assert.ok(htmlOut.includes("years"));
    // Privacy banner shown; raw password and empty/undefined/"Unknown" fields strictly omitted
    assert.ok(htmlOut.includes("Review &amp; Privacy Notice"));
    assert.ok(htmlOut.includes("Configured (hidden for security)"));
    assert.ok(!htmlOut.includes("SuperSecretPassword#1"));
    assert.ok(!htmlOut.includes("undefined"));
    assert.ok(!htmlOut.includes("Unknown"));
  });

  test("Mobile OTP client methods & Choose Profile Method UI enforce existing-user skip and new-user conditional options", async () => {
    api.clearSession();
    const originalFetch = global.fetch;
    try {
      // 1. Existing user OTP verify immediately authenticates & emits login without NEW_REGISTRATION
      const jwtValid = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ id: "u-exist", role: "PATIENT", exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.sig`;
      global.fetch = async (url) => {
        if (url.endsWith("/auth/otp/request")) {
          return { ok: true, status: 200, json: async () => ({ success: true, data: { challengeId: "ch-1", maskedMobile: "******1234", expiresInSeconds: 300 } }) };
        }
        if (url.endsWith("/auth/otp/verify")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: {
                flow: "EXISTING_LOGIN",
                authenticated: true,
                token: jwtValid,
                user: { id: "u-exist", role: "PATIENT", mobile: "+919845001234" }
              }
            })
          };
        }
        return { ok: false, status: 404, json: async () => ({ message: "Not found" }) };
      };

      const reqRes = await api.requestMobileOtp("+919845001234");
      assert.equal(reqRes.success, true);
      const existVerify = await api.verifyMobileOtp({ challengeId: "ch-1", mobile: "+919845001234", otp: "123456" });
      assert.equal(existVerify.authenticated, true);
      assert.equal(existVerify.data.flow, "EXISTING_LOGIN");
      assert.equal(api.isAuthenticated(), true);

      await api.logout();

      // 2. New user OTP verify does NOT authenticate yet and returns registrationToken + honest Aadhaar unavailability
      global.fetch = async (url) => {
        if (url.endsWith("/auth/otp/verify")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: {
                flow: "NEW_REGISTRATION",
                authenticated: false,
                mobile: "+919845009999",
                maskedMobile: "******9999",
                registrationToken: "reg-tok-abc",
                aadhaarAvailable: false,
                aadhaarStatus: { status: "BLOCKED_EXTERNAL_ACCESS", blockingReason: "UIDAI KUA/AUA partner not configured." }
              }
            })
          };
        }
        if (url.endsWith("/auth/otp/complete-registration")) {
          return {
            ok: true,
            status: 201,
            json: async () => ({
              success: true,
              data: {
                authenticated: true,
                token: jwtValid,
                user: { id: "u-new", role: "PATIENT", mobile: "+919845009999" }
              }
            })
          };
        }
        return { ok: false, status: 404, json: async () => ({ message: "Not found" }) };
      };

      const newVerify = await api.verifyMobileOtp({ challengeId: "ch-2", mobile: "+919845009999", otp: "654321" });
      assert.equal(newVerify.authenticated, false);
      assert.equal(newVerify.data.flow, "NEW_REGISTRATION");
      assert.equal(api.isAuthenticated(), false);

      const completed = await api.completeOtpRegistration({ registrationToken: "reg-tok-abc", mobile: "+919845009999", fullName: "New User", password: "Password#1", address: "Bengaluru" });
      assert.equal(completed.authenticated, true);
      assert.equal(api.isAuthenticated(), true);
    } finally {
      global.fetch = originalFetch;
      api.clearSession();
    }

    // 3. Verify index.html compiles cleanly & renderChooseProfileMethod enforces strict conditional display
    const html = fs.readFileSync(path.resolve(__dirname, "../index.html"), "utf8").replace(/\r\n/g, "\n");
    const lastScriptStart = html.lastIndexOf("<script>");
    const lastScriptEnd = html.lastIndexOf("</script>");
    assert.doesNotThrow(() => new vm.Script(html.slice(lastScriptStart + 8, lastScriptEnd)), "index.html inline script must compile cleanly");

    const escBlock = html.slice(html.indexOf("function escapeHtml(value)"), html.indexOf("function openRolePicker()"));
    const methodBlock = html.slice(html.indexOf("function renderChooseProfileMethod()"), html.indexOf("function renderOnboarding()"));
    let renderedShell = null;
    let completedCalled = false;
    const methodCtx = {
      wizard: {
        role: "patient",
        screen: "choose-method",
        verifiedRegistration: {
          mobile: "+919845009999",
          maskedMobile: "******9999",
          registrationToken: "reg-tok-abc",
          aadhaarAvailable: false,
          aadhaarStatus: { blockingReason: "UIDAI KUA/AUA integration is not configured." }
        }
      },
      window: { CareSphereAPI: { isAuthenticated: () => false } },
      renderOnboardingShell: (markup) => { renderedShell = markup; },
      renderOtpVerification: () => { renderedShell = "OTP_FALLBACK"; },
      completeOnboarding: () => { completedCalled = true; }
    };
    vm.createContext(methodCtx);
    vm.runInContext(`${escBlock}\n${methodBlock}`, methodCtx);
    methodCtx.renderChooseProfileMethod();
    assert.ok(renderedShell.includes("Choose Profile Method"));
    assert.ok(renderedShell.includes("Option A: Register using Aadhaar"));
    assert.ok(renderedShell.includes("Unavailable"));
    assert.ok(renderedShell.includes("Option B: Register manually"));
    assert.ok(renderedShell.includes('data-onboarding-action="select-aadhaar-method"'));
    assert.ok(renderedShell.includes('data-onboarding-action="select-manual-method"'));

    // Authenticated existing users MUST NEVER see Choose Profile Method
    renderedShell = null;
    methodCtx.window.CareSphereAPI.isAuthenticated = () => true;
    methodCtx.renderChooseProfileMethod();
    assert.equal(completedCalled, true);
    assert.equal(renderedShell, null);
    assert.ok(
      html.includes('? "choose-method"') && html.includes('data-onboarding-action="${backAction}"'),
      "Back from Step 0 must preserve Choose Profile Method option"
    );
  });

  test("Safe error normalizer eliminates [object Object] across login, OTP, registration, and malformed responses", async () => {
    api.clearSession();
    assert.equal(typeof api.normalizeErrorMessage, "function");
    assert.equal(api.normalizeErrorMessage({ error: { message: "Account locked temporarily." } }), "Account locked temporarily.");
    assert.equal(api.normalizeErrorMessage({ message: "Validation error", errors: [{ msg: "Mobile invalid" }, { message: "Address required" }] }), "Validation error: Mobile invalid; Address required");
    assert.equal(api.normalizeErrorMessage({ errors: [{ message: "Field A" }] }), "Field A");
    assert.equal(api.normalizeErrorMessage("[object Object]", "Safe fallback"), "Safe fallback");
    assert.equal(api.normalizeErrorMessage({}, "Safe fallback"), "Safe fallback");
    assert.equal(api.normalizeErrorMessage(new Error("Invalid input\n    at Object.<anonymous> (/app/auth.js:12:3)")), "Invalid input");
    assert.equal(api.normalizeErrorMessage("SELECT * FROM users WHERE mobile = '+91'"), "A database processing error occurred. Please try again.");
    assert.equal(api.normalizeErrorMessage("Bearer eyJhbGciOiJIUzI1NiJ9.eyJpZCI6IjEifQ.signature"), "Authentication failed. Please sign in again.");

    const originalFetch = global.fetch;
    try {
      global.fetch = async (url) => {
        if (url.endsWith("/auth/login")) {
          return { ok: false, status: 401, json: async () => ({ error: { message: "Nested credential failure." } }) };
        }
        if (url.endsWith("/auth/otp/request")) {
          return { ok: false, status: 503, json: async () => ({ success: false, message: "SMS gateway is not configured.", errors: { code: "BLOCKED_EXTERNAL_ACCESS" } }) };
        }
        if (url.endsWith("/auth/otp/complete-registration")) {
          return { ok: false, status: 400, json: async () => ({ errors: [{ message: "Consent required" }] }) };
        }
        return { ok: false, status: 500, json: async () => ({ weird: {} }) };
      };

      const loginErr = await api.login("+919845000001", "wrong");
      assert.equal(loginErr.success, false);
      assert.equal(loginErr.error, "Nested credential failure.");
      assert.ok(!loginErr.error.includes("[object Object]"));

      const otpErr = await api.requestMobileOtp("+919845000001");
      assert.equal(otpErr.error, "SMS gateway is not configured.");

      const regErr = await api.completeOtpRegistration({ registrationToken: "x", mobile: "+919845000001", fullName: "Test", password: "Password1", address: "BLR" });
      assert.equal(regErr.error, "Consent required");

      const weirdErr = await api.request("/broken");
      assert.equal(weirdErr.error, "CareSphere server error. Please try again shortly.");
      assert.ok(!weirdErr.error.includes("[object Object]"));
    } finally {
      global.fetch = originalFetch;
      api.clearSession();
    }
  });

  test("Landing page separates Sign In (existing users only) from Create Account (OTP -> Aadhaar/Manual -> Consent -> Review)", () => {
    const html = fs.readFileSync(path.resolve(__dirname, "../index.html"), "utf8").replace(/\r\n/g, "\n");

    // 1. Landing page has Sign In & Create Account; Quick Registration is completely absent from Sign In modal
    assert.ok(html.includes('id="splashSignInBtn"'));
    assert.ok(html.includes('id="continueButton" type="button">Create Account</button>'));
    assert.ok(!html.includes("Quick Registration"));
    assert.ok(!html.includes('id="patientRegisterForm"'));

    // Clicking splash Sign In does NOT route straight to dashboard before authentication
    const splashSignInSlice = html.slice(html.indexOf('document.getElementById("splashSignInBtn")'), html.indexOf('document.getElementById("brandLogoBtn")'));
    assert.ok(splashSignInSlice.includes('openModal("auth", { mode: "login" })'));
    assert.ok(!splashSignInSlice.includes("openPatientDashboard"));

    // Create Account starts dedicated registration flow (not Sign In modal)
    assert.ok(html.includes('document.getElementById("continueButton")?.addEventListener("click", startCreateAccountFlow)'));
    assert.ok(html.includes("function renderAadhaarVerification()"));
    assert.ok(html.includes("BLOCKED_EXTERNAL_ACCESS"));

    // Consent checkboxes are never pre-checked in renderConsent or Aadhaar consent UI
    const consentFn = html.slice(html.indexOf("function renderConsent()"), html.indexOf("function renderCreated()"));
    assert.ok(consentFn.includes('${wizard.values.agreeTerms ? "checked" : ""}'));
    assert.ok(!consentFn.includes("checked>"));

    assert.ok(html.includes('id="forgotPasswordLink"'));
    assert.ok(html.includes('class="auth-forgot-link"'));
    assert.ok(html.includes("Why Forgot Password is used:"));
    assert.ok(html.includes('id="modalForgotRequestForm"'));
    assert.ok(html.includes('id="modalForgotResetForm"'));
    assert.equal(typeof api.resetPasswordWithOtp, "function");

    const themeCss = fs.readFileSync(path.resolve(__dirname, "./caresphere-theme.css"), "utf8");
    assert.ok(themeCss.includes(".auth-forgot-link") && themeCss.includes("color: #FFFFFF !important"));

    // Skip buttons completely removed from Sign In modal steps; ONLY permitted on Step 2 (Mobile OTP Verification) in Create Account
    assert.ok(!html.includes("skip-auth-demo"), "Sign In modal must NOT expose any Skip action");
    assert.ok(!html.includes("data-skip-target"), "Sign In modal must NOT expose any data-skip-target button");
    const authModalSlice = html.slice(html.indexOf('if (type === "auth")'), html.indexOf('if (type === "services")'));
    assert.ok(!/>Skip</.test(authModalSlice), "Sign In modal HTML must NOT render any Skip button");

    const skipMatches = html.match(/data-onboarding-action="demo-skip-step"/g) || [];
    assert.equal(skipMatches.length, 1, "Create Account wizard must expose Skip button ONLY on Step 2 (Mobile OTP Verification)");
    assert.ok(html.includes('aria-label="Skip Create Account step 2: Mobile OTP Verification"'));
    assert.ok(!html.includes('data-onboarding-action="demo-exit"'), "Exit Demo button must be removed from Create Account wizard");
    assert.ok(html.includes("Mobile OTP skipped (Unverified mobile · Pending backend registration)"));

    // Legacy header "Skip this step" control is removed from manual wizard steps
    assert.ok(!html.includes("Skip this step"));
    assert.ok(!html.includes("onboarding-skip"));
    const onboardingHtml = fs.readFileSync(path.resolve(__dirname, "../onboarding.html"), "utf8");
    assert.ok(!onboardingHtml.includes("Skip this step"));
    assert.ok(!onboardingHtml.includes("skipSetup"));
    const onboardingScript = onboardingHtml.slice(onboardingHtml.lastIndexOf("<script>") + 8, onboardingHtml.lastIndexOf("</script>"));
    assert.doesNotThrow(() => new vm.Script(onboardingScript));

    // Role selection step inserted cleanly between Choose Profile Method and Aadhaar/Manual steps
    assert.ok(html.includes('function renderChooseRegistrationRole()'));
    assert.ok(html.includes('const PUBLIC_REGISTRATION_ROLES = Object.freeze(["patient"])'));
    assert.ok(html.includes('const CARESPHERE_SELECTABLE_ROLES = Object.freeze(roleCards.map(([id]) => id))'));
    assert.ok(html.includes('data-onboarding-action="continue-after-role"'));
    assert.ok(html.includes('data-onboarding-action="back-to-choose-role"'));
    assert.ok(html.includes('data-onboarding-action="back-to-choose-method"'));

    // Save for later button & handler removed from Basic Information / wizard steps
    assert.ok(!html.includes("Save for later"), "Save for later button must be removed from index.html");
    assert.ok(!html.includes('data-onboarding-action="save"'));
    assert.ok(!html.includes('case "save":'));
    assert.ok(!onboardingHtml.includes("Save for later"), "Save for later button must be removed from onboarding.html");
    assert.ok(!onboardingHtml.includes('data-action="save"'));
    assert.ok(!onboardingHtml.includes('case"save":'));

    const escBlock = html.slice(html.indexOf("function escapeHtml(value)"), html.indexOf("function openRolePicker()"));
    const progressBlock = html.slice(html.indexOf("function getCreateAccountTotalSteps()"), html.indexOf("function renderWizardStep()"));
    const roleStepBlock = html.slice(html.indexOf("function renderChooseRegistrationRole()"), html.indexOf("function renderOnboarding()"));
    let roleShell = null;
    const allNineCards = [
      ["patient", "◉", "Patient / Citizen", "Patient care access"],
      ["doctor", "✚", "Doctor", "Clinical care access"],
      ["nurse", "♡", "Nurse / Medical Staff", "Nursing ward access"],
      ["hospital", "▦", "Hospital Staff", "Hospital coordination"],
      ["ambulance", "↗", "Ambulance Staff", "Emergency dispatch"],
      ["blood", "◉", "Blood Bank Staff", "Blood inventory access"],
      ["supplier", "▤", "Pharmacy / Medical Supplier", "Medicine supply"],
      ["government", "⌂", "Government Healthcare Staff", "Public health monitor"],
      ["admin", "⚙", "System Administrator", "System administration"]
    ];
    const roleCtx = {
      PUBLIC_REGISTRATION_ROLES: ["patient"],
      CARESPHERE_SELECTABLE_ROLES: allNineCards.map(([id]) => id),
      roleCards: allNineCards,
      roleDescriptions: Object.fromEntries(allNineCards.map(([id,,name]) => [id, name])),
      wizard: {
        role: "patient",
        selectedRole: null,
        selectedMethod: "aadhaar",
        inCreateAccountFlow: true,
        demoSkippedSteps: [],
        verifiedRegistration: { mobile: "+919845009999", maskedMobile: "******9999", registrationToken: "tok" }
      },
      window: { CareSphereAPI: { isAuthenticated: () => false } },
      renderOnboardingShell: (markup) => { roleShell = markup; },
      renderOtpVerification: () => { roleShell = "OTP"; },
      renderChooseProfileMethod: () => { roleShell = "CHOOSE_METHOD"; },
      completeOnboarding: () => {}
    };
    vm.createContext(roleCtx);
    vm.runInContext(`${escBlock}\n${progressBlock}\n${roleStepBlock}`, roleCtx);

    // 1. Before selecting a role: all 9 role cards appear in Choose Your Role and Continue is disabled
    roleCtx.renderChooseRegistrationRole();
    assert.ok(roleShell.includes("Choose Your Role"));
    assert.ok(roleShell.includes("Step 4 of 13"));
    assert.ok(roleShell.includes("AADHAAR REGISTRATION"));
    for (const [id,,name] of allNineCards) {
      assert.ok(roleShell.includes(name), `Choose Your Role must display ${name}`);
      assert.ok(roleShell.includes(`data-select-public-role="${id}"`), `Choose Your Role must render selectable card for ${id}`);
    }
    assert.ok(roleShell.includes('id="chooseRoleContinueBtn" data-onboarding-action="continue-after-role" disabled aria-disabled="true"'));
    assert.ok(!roleShell.includes('demo-skip-step'), "Step 4 Choose Your Role must NOT contain any Skip button");
    assert.ok(!roleShell.includes('chooseRoleSkipBtn'));

    // 2. Selecting Manual method + Patient enables Continue, highlights card, and updates progress total to 12
    roleCtx.wizard.selectedMethod = "manual";
    roleCtx.wizard.selectedRole = "patient";
    roleCtx.renderChooseRegistrationRole();
    assert.ok(roleShell.includes("Step 4 of 12"));
    assert.ok(roleShell.includes("MANUAL REGISTRATION"));
    assert.ok(roleShell.includes("Patient / Citizen Selected:"));
    assert.ok(roleShell.includes('aria-checked="true"'));
    assert.ok(!roleShell.includes('disabled aria-disabled="true"'));

    // 3. Selecting an organizational role shows verification requirement; System Administrator explicitly blocks public self-registration
    roleCtx.wizard.selectedRole = "doctor";
    roleCtx.renderChooseRegistrationRole();
    assert.ok(roleShell.includes("Organizational Onboarding &amp; Approval Required:"));
    assert.ok(roleShell.includes("Continue Verification Request"));

    roleCtx.wizard.selectedRole = "admin";
    roleCtx.renderChooseRegistrationRole();
    assert.ok(roleShell.includes("Restricted Role — Public Self-Registration Disabled:"));
    assert.ok(roleShell.includes("View Provisioning Requirements"));

    // 4. Unrecognized role stays rejected and keeps Continue disabled
    roleCtx.wizard.selectedRole = "superuser";
    roleCtx.renderChooseRegistrationRole();
    assert.ok(roleShell.includes('disabled aria-disabled="true"'));

    // All auth form errors normalize messages through safeAuthErrorMessage and render via textContent
    const scriptBody = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
    assert.ok(scriptBody.includes("safeAuthErrorMessage("));
    assert.ok(!scriptBody.includes('showAuthError(res.error ||'));
    assert.doesNotThrow(() => new vm.Script(scriptBody));
  });

  test("Break-Glass Clinician/Responder & Admin Review client methods and RBAC UI enforce role isolation, validation, and escaping", async () => {
    const calls = [];
    let currentSessionUser = { id: "doc-1", role: "DOCTOR" };
    let currentSessionToken = "jwt-doc-token";
    const origGetToken = api.getToken.bind(api);
    const origGetUser = api.getUser.bind(api);
    const origGetAuthState = api.getAuthState.bind(api);
    const origClearSession = api.clearSession.bind(api);
    const origRequest = api.request.bind(api);

    api.getToken = () => currentSessionToken;
    api.getUser = () => currentSessionUser;
    api.getAuthState = () => ({
      authenticated: Boolean(currentSessionToken && currentSessionUser),
      token: currentSessionToken,
      user: currentSessionUser,
      role: currentSessionUser?.role || null
    });
    api.clearSession = () => {
      currentSessionToken = null;
      currentSessionUser = null;
    };
    api.request = async (endpoint, options = {}) => {
      calls.push({ endpoint, method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
      if (endpoint === "/medical-records/emergency-access") {
        return {
          success: true,
          status: 201,
          data: {
            grant: {
              id: "bg-1",
              scope: "EMERGENCY_MINIMUM",
              caseReference: "ER-BLR-991",
              grantedAt: "2026-12-13T10:00:00.000Z",
              expiresAt: "2026-12-13T10:30:00.000Z",
              reviewStatus: "PENDING_REVIEW"
            },
            patient: { id: "pat-1", fullName: "<img src=x onerror=alert(1)>", gender: "Female", dateOfBirth: "1992-05-10" },
            emergencySummary: { bloodGroup: "O+", allergies: "Penicillin", chronicConditions: "Asthma", emergencyContactName: "Rohan" }
          }
        };
      }
      if (endpoint === "/medical-records/emergency-access/review") {
        return {
          success: true,
          status: 200,
          data: [
            {
              id: "bg-1",
              patientId: "pat-1",
              requesterRole: "DOCTOR",
              requesterName: "Dr. Priya",
              caseReference: "ER-BLR-991",
              reason: "Acute cardiac distress triage",
              scope: "EMERGENCY_MINIMUM",
              grantedAt: "2026-12-13T10:00:00.000Z",
              expiresAt: "2099-01-01T00:00:00.000Z",
              reviewStatus: "PENDING_REVIEW"
            }
          ]
        };
      }
      return {
        success: true,
        status: 200,
        data: { id: "bg-1", reviewStatus: "ACKNOWLEDGED", reviewedAt: "2026-12-13T10:05:00.000Z" }
      };
    };

    try {
      // 1. Verify API client helper methods
      await api.requestEmergencyAccess({ patientIdentifier: "+91 98450 11111", caseReference: "ER-BLR-991", reason: "Acute trauma care justified" });
      await api.getEmergencyAccessReview();
      await api.reviewEmergencyAccess("bg-1", "ACKNOWLEDGED");
      assert.deepEqual(calls.map(c => `${c.method} ${c.endpoint}`), [
        "POST /medical-records/emergency-access",
        "GET /medical-records/emergency-access/review",
        "PATCH /medical-records/emergency-access/bg-1/review"
      ]);

      // 2. Verify extracted UI helpers from index.html
      const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
      const roleInfoBlock = html.slice(html.indexOf("const roleInfo = {"), html.indexOf("const roleCards = ["));
      const escBlock = html.slice(html.indexOf("function escapeHtml(value)"), html.indexOf("function openRolePicker()"));
      const bgBlock = html.slice(html.indexOf("/* 9B. BREAK-GLASS EMERGENCY ACCESS"), html.indexOf("/* 10. ROUTE DISPATCHER */"));
      let rendered = 0;
      const toasts = [];
      let cleared = false;

      const uiCtx = {
        window: { CareSphereAPI: api },
        sectionHeading: (title, sub) => `<h1>${title}</h1><p>${sub}</p>`,
        safeAuthErrorMessage: (err, fallback) => api.normalizeErrorMessage(err, fallback),
        render: () => { rendered += 1; },
        showToast: (msg) => { toasts.push(msg); },
        clearAuthenticatedUiState: () => { cleared = true; api.clearSession(); },
        apiResourceState: {
          breakGlass: {
            submitting: false,
            error: null,
            grantResult: null,
            sessionHistory: [],
            reviewLoading: false,
            reviewError: null,
            reviewItems: [],
            reviewFilter: "pending",
            reviewActionId: null,
            reviewActionStatus: null
          }
        }
      };
      vm.createContext(uiCtx);
      const { roleInfo: extractedRoleInfo } = vm.runInContext(`${roleInfoBlock}\n${escBlock}\n${bgBlock}\n({ roleInfo });`, uiCtx);

      // Role-based nav visibility: Emergency Access only for doctor/ambulance; Access Review only for admin; none for patient
      assert.equal(extractedRoleInfo.doctor.nav.some(item => item[3] === "emergency-access"), true);
      assert.equal(extractedRoleInfo.ambulance.nav.some(item => item[3] === "emergency-access"), true);
      assert.equal(extractedRoleInfo.admin.nav.some(item => item[3] === "access-review"), true);
      assert.equal(extractedRoleInfo.patient.nav.some(item => item[3] === "emergency-access" || item[3] === "access-review"), false);

      // Patient blocked from clinician request UI & admin review UI
      currentSessionUser = { id: "pat-1", role: "PATIENT" };
      assert.ok(uiCtx.renderEmergencyAccessPage().includes("Authorized Clinician or Responder Session Required:"));
      assert.ok(!uiCtx.renderEmergencyAccessPage().includes('id="breakGlassRequestForm"'));
      assert.ok(uiCtx.renderAccessReviewPage().includes("Administrator Authorization Required:"));
      assert.ok(!uiCtx.renderAccessReviewPage().includes('data-review-filter="pending"'));
      const patSubmit = await uiCtx.submitBreakGlassAccessRequest({ patientIdentifier: "p1", caseReference: "ER-001", reason: "Emergency triage justification long" });
      assert.equal(patSubmit.success, false);
      const patRev = await uiCtx.submitBreakGlassReviewDecision("bg-1", "ACKNOWLEDGED");
      assert.equal(patRev.success, false);

      // Doctor form validation + duplicate submit guard + escaped XSS rendering
      currentSessionUser = { id: "doc-1", role: "DOCTOR" };
      const missingPat = await uiCtx.submitBreakGlassAccessRequest({ patientIdentifier: "", caseReference: "ER-100", reason: "Valid reason length 15+" });
      assert.equal(missingPat.success, false);
      assert.ok(uiCtx.apiResourceState.breakGlass.error.includes("Patient ID"));

      const shortCase = await uiCtx.submitBreakGlassAccessRequest({ patientIdentifier: "+91 98450 11111", caseReference: "ER", reason: "Valid reason length 15+" });
      assert.equal(shortCase.success, false);
      assert.ok(uiCtx.apiResourceState.breakGlass.error.includes("4 characters"));

      const shortReason = await uiCtx.submitBreakGlassAccessRequest({ patientIdentifier: "+91 98450 11111", caseReference: "ER-BLR-991", reason: "short" });
      assert.equal(shortReason.success, false);
      assert.ok(uiCtx.apiResourceState.breakGlass.error.includes("15 characters"));

      uiCtx.apiResourceState.breakGlass.submitting = true;
      const dupBlock = await uiCtx.submitBreakGlassAccessRequest({ patientIdentifier: "+91 98450 11111", caseReference: "ER-BLR-991", reason: "Valid clinical emergency reason" });
      assert.equal(dupBlock.blocked, true);
      uiCtx.apiResourceState.breakGlass.submitting = false;

      const okSubmit = await uiCtx.submitBreakGlassAccessRequest({ patientIdentifier: "+91 98450 11111", caseReference: "ER-BLR-991", reason: "Acute cardiac distress emergency triage" });
      assert.equal(okSubmit.success, true);
      const docHtml = uiCtx.renderEmergencyAccessPage();
      assert.ok(docHtml.includes("Request Break-Glass Access"));
      assert.ok(docHtml.includes("Emergency Access History"));
      assert.ok(!docHtml.includes("<img src=x onerror=alert(1)>"), "Untrusted patient name must be HTML-escaped");
      assert.ok(docHtml.includes("&lt;img src=x onerror=alert(1)&gt;"));

      // 401 session expiry clears authenticated state cleanly
      const mockReq = api.request;
      api.request = async () => ({ success: false, status: 401, error: "Token expired" });
      await uiCtx.submitBreakGlassAccessRequest({ patientIdentifier: "+91 98450 11111", caseReference: "ER-BLR-991", reason: "Acute cardiac distress emergency triage" });
      assert.equal(cleared, true);
      api.request = mockReq;

      // Administrator review UI renders Pending Requests & Emergency Access History and updates grant status
      currentSessionUser = { id: "adm-1", role: "ADMINISTRATOR" };
      currentSessionToken = "jwt-adm-token";
      uiCtx.apiResourceState.breakGlass.reviewItems = [
        {
          id: "bg-1",
          patientId: "pat-1",
          requesterRole: "DOCTOR",
          requesterName: "Dr. Priya",
          caseReference: "ER-BLR-991",
          reason: "Acute cardiac distress triage",
          scope: "EMERGENCY_MINIMUM",
          grantedAt: "2026-12-13T10:00:00.000Z",
          expiresAt: "2099-01-01T00:00:00.000Z",
          reviewStatus: "PENDING_REVIEW"
        },
        {
          id: "bg-old",
          patientId: "pat-2",
          requesterRole: "AMBULANCE_STAFF",
          requesterName: "EMRI Unit",
          caseReference: "ER-OLD-002",
          reason: "Unconscious trauma handover",
          scope: "EMERGENCY_MINIMUM",
          grantedAt: "2025-01-01T00:00:00.000Z",
          expiresAt: "2025-01-01T00:30:00.000Z",
          reviewStatus: "FLAGGED"
        }
      ];
      const pendingView = uiCtx.renderAccessReviewPage();
      assert.ok(pendingView.includes("Pending Requests (1)"));
      assert.ok(pendingView.includes("Emergency Access History (2)"));
      assert.ok(pendingView.includes("ER-BLR-991"));
      assert.ok(!pendingView.includes("ER-OLD-002"));

      uiCtx.apiResourceState.breakGlass.reviewFilter = "all";
      const historyView = uiCtx.renderAccessReviewPage();
      assert.ok(historyView.includes("ER-OLD-002"));
      assert.ok(historyView.includes("Expired (30m TTL)"));

      await uiCtx.submitBreakGlassReviewDecision("bg-1", "ACKNOWLEDGED");
      assert.equal(uiCtx.apiResourceState.breakGlass.reviewItems[0].reviewStatus, "ACKNOWLEDGED");
      assert.ok(toasts.some(m => m.includes("ACKNOWLEDGED")));
      assert.ok(rendered > 0);
    } finally {
      api.getToken = origGetToken;
      api.getUser = origGetUser;
      api.getAuthState = origGetAuthState;
      api.clearSession = origClearSession;
      api.request = origRequest;
    }
  });

  test("Authoritative role resolution, session restoration, account switching, and tampered/missing role rejection", async () => {
    api.clearSession();

    // 1. Canonical role resolver maps all 9 CareSphere roles and rejects missing/unknown roles (never PATIENT fallback)
    assert.equal(api.resolveRoleInfo("PATIENT").viewRole, "patient");
    assert.equal(api.resolveRoleInfo("DOCTOR").viewRole, "doctor");
    assert.equal(api.resolveRoleInfo("NURSE").viewRole, "nurse");
    assert.equal(api.resolveRoleInfo("HOSPITAL_STAFF").viewRole, "hospital");
    assert.equal(api.resolveRoleInfo("BLOOD_BANK_STAFF").viewRole, "blood");
    assert.equal(api.resolveRoleInfo("AMBULANCE_STAFF").viewRole, "ambulance");
    assert.equal(api.resolveRoleInfo("SUPPLIER").viewRole, "supplier");
    assert.equal(api.resolveRoleInfo("GOVERNMENT").viewRole, "government");
    assert.equal(api.resolveRoleInfo("ADMINISTRATOR").viewRole, "admin");
    assert.equal(api.resolveRoleInfo("SYSTEM_ADMIN").viewRole, "admin");
    assert.equal(api.resolveRoleInfo(null), null);
    assert.equal(api.resolveRoleInfo(""), null);
    assert.equal(api.resolveRoleInfo("UNKNOWN_ROLE"), null);

    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    const makeJwt = (id, role) =>
      `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ id, role, exp: futureExp })).toString("base64url")}.sig`;

    const origFetch = global.fetch;
    try {
      // 2. Login as ADMINISTRATOR -> preserves ADMINISTRATOR across restoreSession and getMyProfile
      const adminJwt = makeJwt("usr-admin-1", "ADMINISTRATOR");
      global.fetch = async (url) => {
        if (url.endsWith("/auth/login")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: {
                token: adminJwt,
                user: { id: "usr-admin-1", role: "ADMINISTRATOR", email: "admin@caresphere.gov.in", profile: { fullName: "State Health Admin" } }
              }
            })
          };
        }
        if (url.endsWith("/auth/me") || url.endsWith("/users/me")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: { id: "usr-admin-1", role: "ADMINISTRATOR", email: "admin@caresphere.gov.in", profile: { fullName: "State Health Admin" } }
            })
          };
        }
        if (url.endsWith("/auth/logout")) {
          return { ok: true, status: 200, json: async () => ({ success: true }) };
        }
        return { ok: false, status: 404, json: async () => ({ message: "Not found" }) };
      };

      const adminLogin = await api.login("admin@caresphere.gov.in", "CareSphere@2026");
      assert.equal(adminLogin.authenticated, true);
      assert.equal(api.getAuthState().role, "ADMINISTRATOR");
      assert.equal(api.getAuthState().viewRole, "admin");

      const restored = await api.restoreSession();
      assert.equal(restored.authenticated, true);
      assert.equal(restored.role, "ADMINISTRATOR");
      assert.equal(restored.viewRole, "admin");

      await api.getMyProfile();
      assert.equal(api.getAuthState().role, "ADMINISTRATOR", "Loading profile must never overwrite role");

      // 3. Tampered sessionStorage user role (mismatch vs JWT) -> rejected cleanly, never Patient fallback
      global.sessionStorage.setItem("caresphere_user_session", JSON.stringify({ id: "usr-admin-1", role: "PATIENT" }));
      const tamperedState = api.getAuthState();
      assert.equal(tamperedState.authenticated, false);
      assert.equal(tamperedState.role, null);
      assert.match(tamperedState.roleError || "", /mismatch/i);

      // 4. Logout & switch to DOCTOR without page refresh
      await api.logout();
      assert.equal(api.isAuthenticated(), false);

      const docJwt = makeJwt("usr-doctor-1", "DOCTOR");
      global.fetch = async (url) => {
        if (url.endsWith("/auth/login")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: {
                token: docJwt,
                user: { id: "usr-doctor-1", role: "DOCTOR", email: "dr.priya@dgh.caresphere.gov.in", profile: { fullName: "Dr. Priya Sharma" } }
              }
            })
          };
        }
        return { ok: false, status: 404, json: async () => ({ message: "Not found" }) };
      };
      const docLogin = await api.login("dr.priya@dgh.caresphere.gov.in", "CareSphere@2026");
      assert.equal(docLogin.authenticated, true);
      assert.equal(api.getAuthState().role, "DOCTOR");
      assert.equal(api.getAuthState().viewRole, "doctor");

      // 5. Token present in sessionStorage without user -> pendingRestore=true, NEVER Patient fallback
      global.sessionStorage.setItem("caresphere_jwt_token", adminJwt);
      global.sessionStorage.removeItem("caresphere_user_session");
      const pendingState = api.getAuthState();
      assert.equal(pendingState.authenticated, false);
      assert.equal(pendingState.pendingRestore, true);
      assert.equal(pendingState.viewRole, null);
      assert.equal(pendingState.role, null);

      // 6. Switching across all remaining valid backend roles preserves exact viewRole without Patient leakage
      for (const [bRole, expectedView] of [
        ["NURSE", "nurse"],
        ["AMBULANCE_STAFF", "ambulance"],
        ["BLOOD_BANK_STAFF", "blood"],
        ["SUPPLIER", "supplier"],
        ["GOVERNMENT", "government"]
      ]) {
        const tJwt = makeJwt(`usr-${expectedView}`, bRole);
        assert.equal(api.setSession(tJwt, { id: `usr-${expectedView}`, role: bRole }, "switch"), true);
        assert.equal(api.getAuthState().role, bRole);
        assert.equal(api.getAuthState().viewRole, expectedView);
      }

      // 7. Login with missing/invalid role fails explicitly without becoming PATIENT
      const badRoleRes = api.setSession(adminJwt, { id: "usr-bad", role: null }, "test-bad");
      assert.equal(badRoleRes, false);
      assert.equal(api.isAuthenticated(), false);
    } finally {
      global.fetch = origFetch;
      api.clearSession();
    }

    // 8. Verify index.html helper functions enforce zero Patient fallback & register all Predictor + role dashboards
    const html = fs.readFileSync(path.resolve(__dirname, "../index.html"), "utf8");
    assert.ok(!html.includes("if (profile && roleInfo[profile.role])"), "Undeclared profile ReferenceError must be removed");
    assert.ok(!html.includes("Explore connected care"), "Legacy generic Patient booking stub must not appear inside non-Patient modules");
    for (const fnName of [
      "renderPatientHome",
      "renderDoctorDashboard",
      "renderNurseDashboard",
      "renderHospitalDashboard",
      "renderAmbulanceDashboard",
      "renderBloodBankDashboard",
      "renderSupplierDashboard",
      "renderGovernmentDashboard",
      "renderAdminDashboard",
      "renderNonPatientSection"
    ]) {
      assert.ok(html.includes(`function ${fnName}`), `index.html must define ${fnName}`);
    }
    for (const route of ["disease-predictor", "doctor-predictor", "hospital-predictor", "admin-predictor"]) {
      assert.ok(html.includes(`"${route}"`), `index.html route tables must include ${route}`);
    }
    const mapStart = html.indexOf("function resolveViewRoleMeta");
    const mapEnd = html.indexOf("function updateRoleDisplay");
    assert.ok(mapStart !== -1 && mapEnd > mapStart);
    const mapCtx = { window: { CareSphereAPI: api } };
    vm.createContext(mapCtx);
    vm.runInContext(html.slice(mapStart, mapEnd), mapCtx);
    assert.equal(mapCtx.mapBackendRoleToViewRole("ADMINISTRATOR"), "admin");
    assert.equal(mapCtx.mapBackendRoleToViewRole("DOCTOR"), "doctor");
    assert.equal(mapCtx.mapBackendRoleToViewRole("HOSPITAL_STAFF"), "hospital");
    assert.equal(mapCtx.mapBackendRoleToViewRole(null), null);
    assert.equal(mapCtx.mapBackendRoleToViewRole(""), null);
    assert.equal(mapCtx.mapBackendRoleToViewRole("NOT_A_ROLE"), null);
  });

  test("EMAIL OTP FRONTEND FLOW: login defers session until verifyEmailLoginOtp, preserves roles, and sanitizes resend/errors", async () => {
    api.clearSession();
    const origFetch = global.fetch;
    const calls = [];
    const buildJwt = (id, role) => {
      const h = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
      const p = Buffer.from(JSON.stringify({ id, role, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
      return `${h}.${p}.sig`;
    };
    const doctorJwt = buildJwt("usr-doc-email-otp", "DOCTOR");

    try {
      global.fetch = async (url, options) => {
        calls.push({ url, body: options?.body ? JSON.parse(options.body) : null });
        if (url.includes("/api/auth/login")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              message: "Verification code sent to your registered email address.",
              data: {
                requiresOtp: true,
                emailOtpRequired: true,
                challengeId: "ch-email-1",
                maskedEmail: "d***a@dgh.caresphere.gov.in",
                expiresInSeconds: 300,
                resendCooldownSeconds: 60
              }
            })
          };
        }
        if (url.includes("/api/auth/resend-otp")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: {
                requiresOtp: true,
                challengeId: "ch-email-2",
                maskedEmail: "d***a@dgh.caresphere.gov.in",
                expiresInSeconds: 300,
                resendCooldownSeconds: 60,
                remainingResends: 2
              }
            })
          };
        }
        if (url.includes("/api/auth/verify-otp")) {
          const parsed = JSON.parse(options.body);
          if (parsed.otp !== "654321") {
            return {
              ok: false,
              status: 401,
              json: async () => ({
                success: false,
                message: "Incorrect verification code. 4 attempt(s) remaining.",
                errors: { code: "EMAIL_OTP_INVALID", attemptsRemaining: 4 }
              })
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: {
                token: doctorJwt,
                user: { id: "usr-doc-email-otp", role: "DOCTOR", email: "dr.priya@dgh.caresphere.gov.in" }
              }
            })
          };
        }
        return { ok: false, status: 404, json: async () => ({ message: "Not found" }) };
      };

      // Step 1: password accepted (using mobile OR email identifier) -> NO session/token stored yet
      const step1 = await api.login("+91 98450 11223", "CareSphere@2026");
      assert.equal(step1.success, true);
      assert.equal(step1.authenticated, false);
      assert.equal(step1.requiresOtp, true);
      assert.equal(step1.data.challengeId, "ch-email-1");
      assert.equal(step1.data.maskedEmail, "d***a@dgh.caresphere.gov.in");
      assert.equal(api.getToken(), null);
      assert.equal(api.isAuthenticated(), false);

      // Resend rotates challenge
      const resendRes = await api.resendEmailLoginOtp({ challengeId: "ch-email-1" });
      assert.equal(resendRes.success, true);
      assert.equal(resendRes.data.challengeId, "ch-email-2");

      // Wrong OTP stays unauthenticated with clear error and attemptsRemaining preserved
      const badOtp = await api.verifyEmailLoginOtp({ challengeId: "ch-email-2", otp: "111111" });
      assert.equal(badOtp.success, false);
      assert.equal(badOtp.authenticated, false);
      assert.equal(badOtp.code, "EMAIL_OTP_INVALID");
      assert.equal(badOtp.attemptsRemaining, 4);
      assert.equal(api.getToken(), null);

      // Correct OTP with pasted/non-digit characters sanitized completes auth with DOCTOR role preserved
      const goodOtp = await api.verifyEmailLoginOtp({ challengeId: "ch-email-2", otp: "65-43 21" });
      assert.equal(goodOtp.success, true);
      assert.equal(goodOtp.authenticated, true);
      assert.equal(api.getToken(), doctorJwt);
      assert.equal(api.getAuthState().role, "DOCTOR");
      assert.equal(api.getAuthState().viewRole, "doctor");

      // Cooldown 429 propagates retryAfterSeconds cleanly from json.errors
      global.fetch = async () => ({
        ok: false,
        status: 429,
        json: async () => ({
          success: false,
          message: "Please wait 42s before requesting another verification code.",
          errors: { code: "EMAIL_OTP_COOLDOWN", retryAfterSeconds: 42 }
        })
      });
      const cooldownRes = await api.resendEmailLoginOtp({ challengeId: "ch-email-2" });
      assert.equal(cooldownRes.success, false);
      assert.equal(cooldownRes.code, "EMAIL_OTP_COOLDOWN");
      assert.equal(cooldownRes.retryAfterSeconds, 42);
    } finally {
      global.fetch = origFetch;
      api.clearSession();
    }

    // Verify index.html defines Email OTP modal UX & passes vm.Script syntax compilation
    const html = fs.readFileSync(path.resolve(__dirname, "../index.html"), "utf8");
    for (const marker of [
      "Verify your email address",
      "Enter the six-digit code sent to your registered email.",
      'id="modalEmailOtpVerifyForm"',
      'id="emailOtpInput"',
      'id="emailOtpExpiryCountdown"',
      'id="emailOtpExpiredBanner"',
      'id="emailOtpResendInfo"',
      'id="resendEmailOtpBtn"',
      'data-action="resend-email-otp"',
      "Back to Sign In / Change Account",
      "clearEmailOtpTimer",
      "startEmailOtpResendCountdown",
      "markEmailOtpExpiredUi",
      "verifyEmailLoginOtp",
      "resendEmailLoginOtp"
    ]) {
      assert.ok(html.includes(marker), `index.html missing Email OTP UI hook: ${marker}`);
    }

    // Regression check: showToast() MUST NOT wipe open modals in #overlays (root cause fix!)
    const toastFnStart = html.indexOf("function showToast(message) {");
    const toastFnEnd = html.indexOf("function openModal(kind", toastFnStart);
    assert.ok(toastFnStart !== -1 && toastFnEnd > toastFnStart);
    const toastNodes = [];
    let modalSurvives = true;
    const fakeOverlays = {
      children: [{ id: "emailOtpBackdrop" }],
      querySelectorAll(sel) {
        return sel === ".toast" ? toastNodes.slice() : [];
      },
      appendChild(node) {
        toastNodes.push(node);
        this.children.push(node);
      },
      set innerHTML(_val) {
        modalSurvives = false;
      },
      get innerHTML() {
        return modalSurvives ? "<div id='emailOtpBackdrop'></div>" : "";
      }
    };
    const toastCtx = {
      toastTimer: null,
      safeAuthErrorMessage: (m) => String(m),
      setTimeout: (fn) => {
        fn();
        return 1;
      },
      clearTimeout: () => {},
      clearInterval: () => {},
      window: { setInterval: () => 1 },
      document: {
        getElementById: (id) => (id === "overlays" ? fakeOverlays : null),
        createElement: (tag) => ({
          tagName: tag.toUpperCase(),
          className: "",
          textContent: "",
          setAttribute() {},
          remove() {
            const idx = toastNodes.indexOf(this);
            if (idx !== -1) toastNodes.splice(idx, 1);
          }
        })
      }
    };
    vm.createContext(toastCtx);
    vm.runInContext(html.slice(toastFnStart, toastFnEnd), toastCtx);
    toastCtx.showToast("Verification code sent to your registered email.");
    assert.equal(modalSurvives, true, "showToast must NEVER overwrite #overlays.innerHTML and destroy Email OTP modal");
    assert.equal(toastNodes.length, 0, "toast timeout cleans up .toast elements cleanly without touching modal");

    const scriptMatches = Array.from(html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi));
    assert.ok(scriptMatches.length > 0);
    for (const m of scriptMatches) {
      assert.doesNotThrow(() => new vm.Script(m[1]));
    }
  });

  test("STEP 1 REGISTRATION EMAIL ADDRESS FIELD: preserves 12-step UI order, validates/normalizes emails, persists through Back/Skip/Review", () => {
    const html = fs.readFileSync(path.resolve(__dirname, "../index.html"), "utf8");

    // 1. Verify Step 1 Email Address field is placed strictly BELOW Mobile Number and BEFORE verification info
    const step1Start = html.indexOf('id="wizardOtpRequestForm"');
    const step1End = html.indexOf("</form>", step1Start);
    assert.ok(step1Start !== -1 && step1End > step1Start);
    const step1Markup = html.slice(step1Start, step1End);

    const fullNameIdx = step1Markup.indexOf('id="otpFullNameInput"');
    const mobileIdx = step1Markup.indexOf('id="otpMobileInput"');
    const emailIdx = step1Markup.indexOf('id="otpEmailInput"');
    const hintIdx = step1Markup.indexOf("We send an expiring 6-digit verification code");
    assert.ok(fullNameIdx !== -1 && mobileIdx > fullNameIdx, "Full Name must precede Mobile Number");
    assert.ok(emailIdx > mobileIdx, "Email Address must sit directly BELOW Mobile Number");
    assert.ok(hintIdx > emailIdx, "Verification information must remain BELOW Email Address");

    assert.ok(step1Markup.includes('Email Address <span class="required-star"'));
    assert.ok(step1Markup.includes('placeholder="Enter your email address (e.g. name@gmail.com)"'));
    assert.ok(step1Markup.includes('type="email"'));
    assert.ok(step1Markup.includes("Back to welcome"));
    assert.ok(!step1Markup.includes('data-onboarding-action="demo-skip-step"'), "Step 1 Basic Details must NOT have a Skip button");
    assert.ok(!step1Markup.includes(">Skip<"));
    assert.ok(step1Markup.includes("Send Verification Code"));
    assert.ok(step1Markup.includes("renderWizardProgressBar(1, totalSteps"));
    assert.ok(html.includes('["Email address", data.email]'), "Final review Contact Information must include email");
    assert.ok(!html.includes("sendLoginOtpEmail") && !step1Markup.includes("verify-otp"), "Step 1 must keep SMS OTP intact without sending email OTP");

    // 2. Execute frontend normalizeAndValidateRegistrationEmail directly
    const fnStart = html.indexOf("const REGISTRATION_EMAIL_REGEX =");
    const fnEnd = html.indexOf("function safeAuthErrorMessage");
    assert.ok(fnStart !== -1 && fnEnd > fnStart);
    const emailCtx = {};
    vm.createContext(emailCtx);
    vm.runInContext(html.slice(fnStart, fnEnd), emailCtx);

    assert.equal(emailCtx.normalizeAndValidateRegistrationEmail("  Aarav.Mehta+care@Gmail.COM ").valid, true);
    assert.equal(emailCtx.normalizeAndValidateRegistrationEmail("  Aarav.Mehta+care@Gmail.COM ").normalized, "aarav.mehta+care@gmail.com");
    assert.equal(emailCtx.normalizeAndValidateRegistrationEmail("clinic.user@hospital.org.in").valid, true);
    assert.equal(emailCtx.normalizeAndValidateRegistrationEmail("").valid, false);
    assert.equal(emailCtx.normalizeAndValidateRegistrationEmail("invalid-email").valid, false);
    assert.equal(emailCtx.normalizeAndValidateRegistrationEmail("bad..dots@gmail.com").valid, false);

    // 3. Verify CODE_MESSAGE_MAP translates backend registration email error codes cleanly
    assert.ok(api.normalizeErrorMessage({ code: "EMAIL_REQUIRED" }).includes("Email address is required"));
    assert.ok(api.normalizeErrorMessage({ code: "INVALID_EMAIL" }).includes("name@gmail.com"));
    assert.ok(api.normalizeErrorMessage({ code: "DUPLICATE_EMAIL" }).includes("already exists"));
    assert.ok(api.normalizeErrorMessage({ code: "WEAK_PASSWORD" }).includes("8-128"));
  });

  test("STEP 7 REGISTRATION PASSWORD & CONFIRM PASSWORD: enforces complexity, matching, show/hide toggle, non-persistence, and redacted review", () => {
    const html = fs.readFileSync(path.resolve(__dirname, "../index.html"), "utf8");

    // 1. Account Details step defines masked Password + Confirm Password + show/hide toggle + strength feedback
    assert.ok(html.includes('{id:"password",label:"Password",type:"password",required:true,minlength:"8"'));
    assert.ok(html.includes('{id:"confirmPassword",label:"Confirm Password",type:"password",required:true,minlength:"8"'));
    assert.ok(html.includes('data-toggle-password="${field.id}"'));
    assert.ok(html.includes('id="wizardPasswordStrength"'));
    assert.ok(html.includes('id="wizardConfirmPasswordHint"'));
    assert.ok(html.includes("Password and Confirm Password do not match."));

    // 2. Final review redacts password cleanly & omits confirmPassword from arbitrary extras
    assert.ok(html.includes('["Password", data.password ? "Configured (hidden for security)" : "Not configured"]'));
    assert.ok(html.includes('"password", "confirmPassword"'));
    assert.ok(html.includes("delete wizard.values.confirmPassword;"));

    // 3. Evaluate password complexity & sanitizeDraftValues in VM sandbox
    const evalStart = html.indexOf("const REGISTRATION_EMAIL_REGEX =");
    const evalEnd = html.indexOf("function safeAuthErrorMessage");
    assert.ok(evalStart !== -1 && evalEnd > evalStart);
    const sanStart = html.indexOf("function sanitizeDraftValues(vals)");
    const sanEnd = html.indexOf("function renderReviewSection(");
    assert.ok(sanStart !== -1 && sanEnd > sanStart);

    const ctx = {};
    vm.createContext(ctx);
    vm.runInContext(html.slice(evalStart, evalEnd) + "\n" + html.slice(sanStart, sanEnd), ctx);

    assert.equal(ctx.evaluateRegistrationPassword("").valid, false);
    assert.equal(ctx.evaluateRegistrationPassword("short1").valid, false);
    assert.equal(ctx.evaluateRegistrationPassword("onlyletters").valid, false);
    assert.equal(ctx.evaluateRegistrationPassword("12345678").valid, false);
    assert.equal(ctx.evaluateRegistrationPassword("CareSphere2026").valid, true);
    assert.equal(ctx.evaluateRegistrationPassword("CareSphere#2026").level, "strong");

    const sanitized = ctx.sanitizeDraftValues({
      fullName: "Aarav Mehta",
      email: "aarav@gmail.com",
      password: "SecretPassword#1",
      confirmPassword: "SecretPassword#1"
    });
    assert.equal(sanitized.fullName, "Aarav Mehta");
    assert.equal(sanitized.email, "aarav@gmail.com");
    assert.equal("password" in sanitized, false, "Plaintext password must NEVER persist in draft storage");
    assert.equal("confirmPassword" in sanitized, false, "Plaintext confirmPassword must NEVER persist in draft storage");

    // 4. Inline scripts compile cleanly
    const scriptMatches = Array.from(html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi));
    assert.ok(scriptMatches.length > 0);
    for (const m of scriptMatches) {
      assert.doesNotThrow(() => new vm.Script(m[1]));
    }
  });

  test("UNIVERSAL 9-ROLE PASSWORD REGISTRATION & POST-REGISTRATION SIGN-IN GATE: all 9 roles define password+confirmPassword, redacted review, and Email OTP Sign-In transition", () => {
    const html = fs.readFileSync(path.resolve(__dirname, "../index.html"), "utf8");

    const rolesStart = html.indexOf("const UNIVERSAL_ACCOUNT_PASSWORD_FIELDS =");
    const rolesEnd = html.indexOf("const supportedCities =", rolesStart);
    assert.ok(rolesStart !== -1 && rolesEnd > rolesStart);

    // 1. Verify ALL 9 roles expose password & confirmPassword fields without altering role keys
    const expectedRoles = ["patient", "doctor", "nurse", "hospital", "blood", "ambulance", "supplier", "government", "admin"];
    const ctx = {};
    vm.createContext(ctx);
    vm.runInContext(html.slice(rolesStart, rolesEnd) + "\nthis.__roleSteps = roleSteps;", ctx);

    for (const roleKey of expectedRoles) {
      const steps = ctx.__roleSteps[roleKey];
      assert.ok(steps && typeof steps === "object", `Missing roleSteps for ${roleKey}`);
      const allFields = Array.isArray(steps)
        ? steps.flatMap(s => s.fields || [])
        : [...(steps.fields || []), ...(steps.additional || []), ...(steps.medical || [])];
      const pwdField = allFields.find(f => f.id === "password");
      const confirmField = allFields.find(f => f.id === "confirmPassword");
      assert.ok(pwdField && pwdField.type === "password" && pwdField.required === true && pwdField.minlength === "8", `Role ${roleKey} must require Password`);
      assert.ok(confirmField && confirmField.type === "password" && confirmField.required === true && confirmField.minlength === "8", `Role ${roleKey} must require Confirm Password`);
    }

    // 2. Verify review redaction & registration transition requires Email OTP Sign-In
    assert.ok(html.includes('["Login identifier", data.mobile && data.email ? `${data.mobile} · ${data.email}` : (data.mobile || data.email)]'));
    assert.ok(html.includes('["Password confirmation", passwordMatchVerified ? "Verified" : "Pending confirmation"]'));
    assert.ok(html.includes('wizard.createdMode = "requires-signin"'));
    assert.ok(html.includes('clearSession?.("registered-pending-signin")'));
    assert.ok(html.includes('data-onboarding-action="open-signin"'));
    assert.ok(html.includes("await window.CareSphereAPI.registerRoleAccount"));
  });

  test("CREATE ACCOUNT WIZARD SKIP CONTROL: Skip appears ONLY on Step 2 Mobile OTP Verification across all 12 steps and 9 roles", () => {
    const html = fs.readFileSync(path.resolve(__dirname, "../index.html"), "utf8");

    const rolesStart = html.indexOf("const commonSteps =");
    const wizardEnd = html.indexOf("function renderOnboarding()", rolesStart);
    assert.ok(rolesStart !== -1 && wizardEnd > rolesStart);
    const escStart = html.indexOf("function escapeHtml(value)");
    const escEnd = html.indexOf("function openRolePicker()");
    assert.ok(escStart !== -1 && escEnd > escStart);

    const renderedScreens = [];
    const wizardState = {
      screen: "otp",
      role: "patient",
      selectedRole: "patient",
      inCreateAccountFlow: true,
      step: 0,
      values: { fullName: "Aarav Mehta", mobile: "+919845009999", email: "aarav@gmail.com" },
      submitting: false,
      createdMode: null,
      verifiedRegistration: null,
      otpChallenge: null,
      selectedMethod: "manual",
      identityVerification: { method: "manual", verifiedFields: [], referenceId: null },
      demoSkippedSteps: []
    };

    const noop = () => {};
    const dummyEl = {
      innerHTML: "",
      textContent: "",
      value: "",
      hidden: true,
      scrollTop: 0,
      style: {},
      classList: { add: noop, remove: noop, toggle: noop },
      setAttribute: noop,
      querySelectorAll: () => [],
      querySelector: () => null,
      focus: noop
    };
    const sandbox = {
      window: null,
      document: {
        getElementById: () => dummyEl,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: noop,
        body: { classList: { add: noop, remove: noop, toggle: noop } }
      },
      sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
      localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
      districtOptions: { Karnataka: ["Bengaluru Urban", "Other"], Other: ["Other"] },
      cityOptions: { "Bengaluru Urban": ["Bengaluru", "Other / Enter city manually"], Other: ["Other / Enter city manually"] },
      roleDetails: {},
      setActiveCity: noop,
      applyTranslatedLabels: noop,
      CARESPHERE_SELECTABLE_ROLES: ["patient", "doctor", "nurse", "hospital", "ambulance", "blood", "supplier", "government", "admin"],
      PUBLIC_REGISTRATION_ROLES: ["patient"],
      roleCards: [
        ["patient", "◉", "Patient / Citizen", "Patient care access"],
        ["doctor", "✚", "Doctor", "Clinical care access"],
        ["nurse", "♡", "Nurse / Medical Staff", "Nursing ward access"],
        ["hospital", "▦", "Hospital Staff", "Hospital coordination"],
        ["ambulance", "↗", "Ambulance Staff", "Emergency dispatch"],
        ["blood", "◉", "Blood Bank Staff", "Blood inventory access"],
        ["supplier", "▤", "Pharmacy / Medical Supplier", "Medicine supply"],
        ["government", "⌂", "Government Healthcare Staff", "Public health monitor"],
        ["admin", "⚙", "System Administrator", "System administration"]
      ],
      roleDescriptions: {
        patient: "Patient / Citizen",
        doctor: "Doctor",
        nurse: "Nurse / Medical Staff",
        hospital: "Hospital Staff",
        ambulance: "Ambulance Staff",
        blood: "Blood Bank Staff",
        supplier: "Pharmacy / Medical Supplier",
        government: "Government Healthcare Staff",
        admin: "System Administrator"
      },
      wizard: wizardState,
      renderOnboardingShell: (markup) => { renderedScreens.push(markup); },
      updateConditionalFields: noop,
      updateWizardPasswordFeedback: noop,
      completeOnboarding: noop
    };
    sandbox.window = sandbox;
    sandbox.CareSphereAPI = { isAuthenticated: () => false };

    const codeSlice = html.slice(escStart, escEnd) + "\n"
      + html.slice(rolesStart, html.indexOf("const wizard =", rolesStart)) + "\n"
      + html.slice(html.indexOf("const wizardStepNames ="), html.indexOf("let welcomeTimer;")) + "\n"
      + html.slice(html.indexOf("function inputAttributes("), wizardEnd);

    vm.createContext(sandbox);
    vm.runInContext(codeSlice, sandbox);

    // 1. Step 1 (Basic Details: otp without otpChallenge) -> NO Skip button
    wizardState.screen = "otp";
    wizardState.otpChallenge = null;
    renderedScreens.length = 0;
    sandbox.renderOtpVerification();
    assert.ok(renderedScreens[0].includes("STEP 1 OF"));
    assert.ok(!renderedScreens[0].includes("demo-skip-step"));
    assert.ok(!/>Skip</.test(renderedScreens[0]));

    // 2. Step 2 (Mobile OTP Verification: otp with otpChallenge) -> MUST show Skip button + Verify & Continue + OTP input + Dev preview
    wizardState.otpChallenge = {
      challengeId: "chg-1",
      mobile: "+919845009999",
      maskedMobile: "******9999",
      expiresInSeconds: 300,
      devOtpPreview: "123456"
    };
    renderedScreens.length = 0;
    sandbox.renderOtpVerification();
    const step2Html = renderedScreens[0];
    assert.ok(step2Html.includes("STEP 2 OF"));
    assert.ok(step2Html.includes('data-onboarding-action="demo-skip-step"'));
    assert.ok(step2Html.includes(">Skip</button>"));
    assert.ok(step2Html.includes('id="otpCodeInput"'));
    assert.ok(step2Html.includes("123456"));
    assert.ok(step2Html.includes('id="wizardOtpVerifyBtn"'));
    assert.ok(step2Html.includes("Change name / mobile"));

    // 3. Simulating Step 2 Skip preserves unverified mobile state
    wizardState.demoSkippedSteps = ["otp-verify"];
    wizardState.verifiedRegistration = null;
    wizardState.identityVerification = { method: "manual", verifiedFields: [], referenceId: null };
    wizardState.otpChallenge = null;

    // 4. Step 3 (Choose Profile Method) -> NO Skip
    renderedScreens.length = 0;
    sandbox.renderChooseProfileMethod();
    assert.ok(!renderedScreens[0].includes("demo-skip-step"));
    assert.ok(!/>Skip</.test(renderedScreens[0]));

    // 5. Step 4 (Choose Your Role) -> NO Skip
    renderedScreens.length = 0;
    sandbox.renderChooseRegistrationRole();
    assert.ok(!renderedScreens[0].includes("demo-skip-step"));
    assert.ok(!/>Skip</.test(renderedScreens[0]));

    // 6. Step 5 Aadhaar (both unavailable & provider-active screens) -> NO Skip
    renderedScreens.length = 0;
    wizardState.selectedMethod = "aadhaar";
    wizardState.verifiedRegistration = { registrationToken: "tok", maskedMobile: "******9999", aadhaarAvailable: false };
    sandbox.renderAadhaarVerification();
    assert.ok(!renderedScreens[0].includes("demo-skip-step"));
    assert.ok(!/>Skip</.test(renderedScreens[0]));

    renderedScreens.length = 0;
    wizardState.verifiedRegistration = { registrationToken: "tok", maskedMobile: "******9999", aadhaarAvailable: true };
    sandbox.renderAadhaarVerification();
    assert.ok(!renderedScreens[0].includes("demo-skip-step"));
    assert.ok(!/>Skip</.test(renderedScreens[0]));

    // 7. Manual steps 0..6 (Steps 5..11) across ALL 9 roles -> NO Skip button anywhere
    wizardState.selectedMethod = "manual";
    wizardState.verifiedRegistration = null;
    const allNineRoles = ["patient", "doctor", "nurse", "hospital", "ambulance", "blood", "supplier", "government", "admin"];
    for (const roleKey of allNineRoles) {
      wizardState.selectedRole = roleKey;
      wizardState.role = roleKey;
      for (let s = 0; s <= 6; s += 1) {
        wizardState.step = s;
        renderedScreens.length = 0;
        sandbox.renderWizardStep();
        assert.ok(!renderedScreens[0].includes("demo-skip-step"), `Role ${roleKey} step ${s} must NOT render demo-skip-step`);
        assert.ok(!/>Skip</.test(renderedScreens[0]), `Role ${roleKey} step ${s} must NOT render a Skip button`);
      }
    }

    // 8. Final review markup accurately marks skipped mobile OTP as UNVERIFIED (never "OTP Verified Mobile")
    wizardState.role = "patient";
    wizardState.selectedRole = "patient";
    wizardState.values = { fullName: "Aarav Mehta", mobile: "+919845009999", email: "aarav@gmail.com", password: "CareSphere#2026", confirmPassword: "CareSphere#2026" };
    const skippedReview = sandbox.reviewMarkup();
    assert.ok(skippedReview.includes("Manual Registration (Mobile OTP Skipped — Unverified)"));
    assert.ok(!skippedReview.includes("Mobile OTP verified"));

    wizardState.verifiedRegistration = { mobile: "+919845009999", registrationToken: "real-tok" };
    wizardState.demoSkippedSteps = [];
    const verifiedReview = sandbox.reviewMarkup();
    assert.ok(verifiedReview.includes("Manual Registration (OTP Verified Mobile)"));
  });
});
