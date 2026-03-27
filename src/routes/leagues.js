const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/leaguesController');

router.get('/', ctrl.getLeagues);
router.get('/:id/standings', ctrl.getStandings);
router.get('/:id/matches', ctrl.getMatches);

module.exports = router;
