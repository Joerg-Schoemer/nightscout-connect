/**
 *
 * https://github.com/jonfawcett/glooko2nightscout-bridge/blob/master/index.js#L146
 * Authors:
 * Jeremy Pollock
 * https://github.com/jpollock
 * Jon Fawcett
 * and others.
 */
const url = require('url');

const helper = require('./convert');

_known_servers = {
  default: 'api.glooko.com'
, development: 'api.glooko.work'
, production: 'externalapi.glooko.com'
, eu: 'eu.api.glooko.com'
};

const Defaults = {
  applicationId: "d89443d2-327c-4a6f-89e5-496bbb0317db"
  , lastGuid: "1e0c094e-1e54-4a4f-8e6a-f94484b53789" // hardcoded, random guid; no Glooko docs to explain need for param or why bad data works
  , login: '/api/v2/users/sign_in'
  , LatestFoods: '/api/v2/foods'
  , LatestInsulins: '/api/v2/insulins'
  , LatestPumpBasals: '/api/v2/pumps/scheduled_basals'
  , LatestPumpBolus: '/api/v2/pumps/normal_boluses'
  , LatestCGMReadings: '/api/v2/cgm/readings'
  , PumpSettings: '/api/v2/external/pumps/settings'
};

function base_for(spec) {
  return url.format({
    protocol: 'https',
    host: spec.glookoServer ? spec.glookoServer : _known_servers[spec.glookoEnv || 'default']
  });
}

function login_payload(opts) {
  return {
    "userLogin": {
      "email": opts.glookoEmail,
      "password": opts.glookoPassword
    },
    "deviceInformation": {
      "deviceModel": "iPhone"
    }
  };
}

function glookoSource(opts, axios) {
  const default_headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/plain, */*',
    'Accept-Encoding': 'gzip, deflate, br',
    'Referer': opts.baseURL,
    'Origin': opts.baseURL,
    'Connection': 'keep-alive',
    'Accept-Language': 'en-GB,en;q=0.9'
  };
  const http = axios.create({baseURL: opts.baseURL, headers: default_headers});
  const impl = {
    authFromCredentials() {
      const payload = login_payload(opts);
      return http.post(Defaults.login, payload)
        .then((response) => {
          console.log("GLOOKO AUTH", response.headers, response.data);
          return {cookies: response.headers['set-cookie'][0], user: response.data};
        })
        .catch((error) => {
          const response = error.response;
          console.error(`GLOOKO AUTH failed: ${response.status} - ${response.data.error}`);
          throw Error(error.data.error);
        });
    },
    sessionFromAuth(auth) {
      return Promise.resolve(auth);
    },
    dataFromSesssion(session, last_known) {
      const two_days_ago = new Date().getTime() - (2 * 24 * 60 * 60 * 1000);
      const last_mills = Math.max(two_days_ago, (last_known && last_known.entries) ? last_known.entries.getTime() : two_days_ago);
      const last_glucose_at = new Date(last_mills);
      const maxCount = Math.ceil(((new Date()).getTime() - last_mills) / (1000 * 60 * 5));
      const lastUpdatedAt = last_glucose_at.toISOString();
      const params = {
        lastGuid: Defaults.lastGuid,
        lastUpdatedAt,
        limit: maxCount,
      };

      function fetcher(endpoint) {
        const headers = default_headers;
        headers["Cookie"] = session.cookies;
        headers["Host"] = "eu.api.glooko.com";
        headers["Sec-Fetch-Dest"] = "empty";
        headers["Sec-Fetch-Mode"] = "cors";
        headers["Sec-Fetch-Site"] = "same-site";
        console.log('GLOOKO FETCHER LOADING', endpoint);
        return http.get(endpoint, {headers, params})
          .then((resp) => resp.data);
      }

      function constructUrl(endpoint) {
        const myDate = new Date();
        const startDate = new Date(two_days_ago);

        return `${endpoint}?patient=${session.user.userLogin.glookoCode}&startDate=${startDate.toISOString()}&endDate=${myDate.toISOString()}`;
      }

      return Promise.all([
        fetcher(constructUrl(Defaults.LatestPumpBasals)),
        fetcher(constructUrl(Defaults.LatestPumpBolus)),
        fetcher(constructUrl(Defaults.LatestCGMReadings)),
      ]).then(function (results) {
        return {
          scheduledBasals: results[0].scheduledBasals,
          normalBoluses: results[1].normalBoluses,
          readings: results[2].readings
        };
      });
    },
    align_to_glucose() {
      // TODO
    },
    transformData(batch) {
      // TODO
      console.log('GLOOKO passing batch for transforming');
      //console.log("TODO TRANSFORM", batch);
      const treatments = helper.generate_nightscout_treatments(batch, opts.glookoTimezoneOffset);
      return {entries: [], treatments};
    },
  };

  function tracker_for ( ) {
    const AxiosTracer = require('../../trace-axios');
    return AxiosTracer(http);
  }
  function generate_driver(builder) {
    builder.support_session({
      authenticate: impl.authFromCredentials,
      authorize: impl.sessionFromAuth,
      // refresh: impl.refreshSession,
      delays: {
        REFRESH_AFTER_SESSSION_DELAY: (1000 * 60 * 60 * 24) - 600000,
        EXPIRE_SESSION_DELAY: 1000 * 60 * 60 * 24,
      }
    });

    builder.register_loop('Glooko', {
      tracker: tracker_for,
      frame: {
        impl: impl.dataFromSesssion,
        align_schedule: impl.align_to_glucose,
        transform: impl.transformData,
        backoff: {
        // wait 2.5 minutes * 2^attempt
          interval_ms: 2.5 * 60 * 1000

        },
        // only try 3 times to get data
        maxRetries: 3
      },
      // expect new data 5 minutes after last success
      expected_data_interval_ms: 5 * 60 * 1000,
      backoff: {
        // wait 2.5 minutes * 2^attempt
        interval_ms: 2.5 * 60 * 1000
      },
    });
    return builder;
  }
  impl.generate_driver = generate_driver;
  return impl;
}

glookoSource.validate = function validate_inputs (input) {
  const baseURL = base_for(input);

  const offset = !isNaN(input.glookoTimezoneOffset) ? input.glookoTimezoneOffset * -60 * 60 * 1000 : 0
  console.log('GLOOKO using ms offset:', offset, input.glookoTimezoneOffset);

  const config = {
    glookoEnv: input.glookoEnv,
    glookoServer: input.glookoServer,
    glookoEmail: input.glookoEmail,
    glookoPassword: input.glookoPassword,
    glookoTimezoneOffset: offset,
    baseURL
  };
  const errors = [];
  if (!config.glookoEmail) {
    errors.push({desc: "The Glooko User Login Email is required.. CONNECT_GLOOKO_EMAIL must be an email belonging to an active Glooko User to log in.", err: new Error('CONNECT_GLOOKO_EMAIL') } );
  }
  if (!config.glookoPassword) {
    errors.push({desc: "Glooko User Login Password is required. CONNECT_GLOOKO_PASSWORD must be the password for the Glooko User Login.", err: new Error('CONNECT_GLOOKO_PASSWORD') } );
  }
  let ok = errors.length === 0;
  config.kind = ok ? 'glooko' : 'disabled';
  return { ok, errors, config };
}
module.exports = glookoSource;
