const express = require('express');
const router = express.Router();

router.use('/leagues', require('./leagues'));
router.use('/matches', require('./matches'));
router.use('/admin', require('./admin'));
router.get('/insights', require('../controllers/insightsController').getInsights);

module.exports = router;
