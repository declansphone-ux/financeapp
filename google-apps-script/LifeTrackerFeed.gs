/* ==========================================================================
   LIFE TRACKER FEED for the budget app

   A small, separate Apps Script project that lets the budget app read three
   things from your "Life Tracker Data" spreadsheet: weigh-ins (Metrics),
   food and energy (Energy) and runs (StravaRuns). It only reads, and only
   answers a request that carries the secret key. The Life Tracker itself is
   untouched and stays private.

   Setup, once:
     1. script.google.com > New project. Name it "Life Tracker feed".
     2. Replace Code.gs with this file and save.
     3. In feedSetup below, paste your spreadsheet's ID between the quotes.
        It's the long part of the Life Tracker Data link:
        docs.google.com/spreadsheets/d/<THIS PART>/edit
     4. Choose feedSetup in the function dropdown and click Run. Authorise.
        The log shows a key. Then blank the ID out again (it's saved).
     5. Deploy > New deployment > Web app. Execute as: Me.
        Who has access: Anyone. Deploy and copy the web app URL.
     6. In Netlify, add two environment variables (secret):
          LIFE_FEED_URL  = the web app URL
          LIFE_FEED_KEY  = the key from step 4
        then redeploy the budget app.

   "Anyone" is needed because the budget app's server calls this link, not a
   signed-in browser. Without the key it returns nothing but an error.
   ========================================================================== */

var FEED = { SHEET: 'FEED_SHEET_ID', KEY: 'FEED_KEY' };

function feedSetup() {
  var SHEET_ID = '';   // paste the Life Tracker Data spreadsheet ID here, run, then blank it again

  var p = PropertiesService.getScriptProperties();
  if (SHEET_ID) p.setProperty(FEED.SHEET, SHEET_ID.trim());
  var id = p.getProperty(FEED.SHEET);
  if (!id) throw new Error('Paste the spreadsheet ID into SHEET_ID first.');
  var ss = SpreadsheetApp.openById(id); // fails here if the ID is wrong
  if (!p.getProperty(FEED.KEY)) p.setProperty(FEED.KEY, Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  Logger.log('Reading from: ' + ss.getName());
  Logger.log('LIFE_FEED_KEY (put this in Netlify): ' + p.getProperty(FEED.KEY));
}

/** Prints the key again, if you need it. */
function feedShowKey() {
  Logger.log('LIFE_FEED_KEY: ' + PropertiesService.getScriptProperties().getProperty(FEED.KEY));
}

/** Makes a new key. The old one stops working; update Netlify afterwards. */
function feedNewKey() {
  PropertiesService.getScriptProperties().deleteProperty(FEED.KEY);
  feedSetup();
}

function doGet(e) {
  var p = PropertiesService.getScriptProperties();
  var key = p.getProperty(FEED.KEY);
  var params = (e && e.parameter) || {};
  if (!key || !safeEqual_(String(params.key || ''), key)) return json_({ ok: false, error: 'Not allowed.' });
  try {
    var days = Math.max(1, Math.min(400, parseInt(params.days, 10) || 90));
    var ss = SpreadsheetApp.openById(p.getProperty(FEED.SHEET));
    var tz = Session.getScriptTimeZone() || 'Europe/London';
    var today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
    var from = Utilities.formatDate(new Date(Date.now() - days * 864e5), tz, 'yyyy-MM-dd');
    var keep = function (d) { return d && d >= from && d <= today; };

    var config = {};
    rows_(ss, 'Config').forEach(function (r) { config[String(r.key)] = r.value; });

    var weights = rows_(ss, 'Metrics').map(function (r) {
      return { date: day_(r.date, tz), weight: num_(r.weight), fat: num_(r.bodyFat) };
    }).filter(function (r) { return keep(r.date) && (r.weight !== null || r.fat !== null); });

    var energy = rows_(ss, 'Energy').map(function (r) {
      return { date: day_(r.date, tz), eaten: num_(r.eaten), protein: num_(r.protein), active: num_(r.active),
               resting: num_(r.resting), asOfMin: num_(r.asOfMin) };
    }).filter(function (r) { return keep(r.date); });

    var runs = rows_(ss, 'StravaRuns').map(function (r) {
      var start = stamp_(r.startDateLocal, tz);
      return { id: String(r.id || ''), date: start.slice(0, 10), time: start.slice(11, 16), name: String(r.name || ''),
               type: String(r.sportType || r.type || ''), distance: num_(r.distance), movingTime: num_(r.movingTime),
               calories: num_(r.calories), avgHr: num_(r.avgHr) };
    }).filter(function (r) { return r.id && keep(r.date); });

    return json_({ ok: true, today: today, tz: tz, weightUnit: String(config.weightUnit || 'kg'),
                   weights: weights, energy: energy, runs: runs });
  } catch (err) {
    return json_({ ok: false, error: 'Could not read the spreadsheet: ' + err.message });
  }
}

/* ---- helpers ---- */

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** A sheet as objects keyed by its header row. A missing sheet is empty. */
function rows_(ss, name) {
  var sh = ss.getSheetByName(name);
  if (!sh || sh.getLastRow() < 2) return [];
  var vals = sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues();
  var head = vals[0].map(String);
  return vals.slice(1).map(function (row) {
    var o = {};
    head.forEach(function (h, i) { o[h] = row[i]; });
    return o;
  });
}

function isDate_(v) { return Object.prototype.toString.call(v) === '[object Date]'; }

function day_(v, tz) {
  if (v === null || v === undefined || v === '') return '';
  if (isDate_(v)) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  return String(v).trim().slice(0, 10);
}

/** Strava's local start time as "yyyy-MM-ddTHH:mm". */
function stamp_(v, tz) {
  if (v === null || v === undefined || v === '') return '';
  if (isDate_(v)) return Utilities.formatDate(v, tz, "yyyy-MM-dd'T'HH:mm");
  return String(v).trim();
}

function num_(v) {
  if (v === null || v === undefined || v === '') return null;
  var n = parseFloat(v);
  return isNaN(n) ? null : n;
}
