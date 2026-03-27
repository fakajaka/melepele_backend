const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/matchesController');

router.get('/:id', ctrl.getMatch);

module.exports = router;
