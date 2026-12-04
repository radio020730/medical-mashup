const { request } = require('../lib/medical-api');
exports.handler = (event) => request(event, 'emergency');
