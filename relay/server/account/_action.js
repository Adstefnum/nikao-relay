import create from './_create.js';
import digest from './_digest.js';
import event from './_event.js';
import google from './_google.js';
import settings from './_settings.js';
import exception from './_exception.js';
import admin from './_admin.js';
import suggest from './_suggest.js';
import partner, { repeatAlarm as alarm } from './_partner.js';

// /api/account/{create,digest,event,google,settings,exception,admin,partner,alarm,suggest} as one function (Vercel Hobby allows 12).
const ACTIONS = { create, digest, event, google, settings, exception, admin, partner, alarm, suggest };

export default (req, res) => {
  const handler = ACTIONS[req.query?.action];
  return handler ? handler(req, res) : res.status(404).json({ error: 'Not found' });
};
