const express = require("express");
const router = express.Router();
const userController = require("../controllers/userController");
const { authenticate } = require("../middleware/auth");

router.get("/me", authenticate, userController.getProfile);
router.patch("/me", authenticate, userController.updateProfile);
router.patch("/me/password", authenticate, userController.changePassword);

router.get("/profile", authenticate, userController.getProfile);
router.put("/profile", authenticate, userController.updateProfile);

module.exports = router;
