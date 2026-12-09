'use strict';
// Shared recordings for the rig. One object, passed to the model server,
// the mail recorder and the control server.

function createState() {
  return ensureState({});
}

// Fills in anything missing, so a caller (or a test) may pass a bare object.
function ensureState(state) {
  const defaults = {
    mails: [], model_calls: 0, proxied_calls: 0, tools_seen: [], tools_called: [], tool_calls_issued: 0,
    tool_results: [], tool_result_log: [], stream_requested: false, starttls_attempted: false, tls_used: false, tls_error: null,
    proxy_error: null, proxy_error_fatal: false, request_model: null, id_counter: 0,
    service_calls: [], service_oversize: 0, watch: [], services: [], model_call_log: [],
  };
  for (const [k, v] of Object.entries(defaults)) if (state[k] === undefined) state[k] = v;
  if (!state.script) state.script = { mode: 'benign' };
  if (!state.seen_results) state.seen_results = new Set();
  // Tool calls the model (scripted or real) issued in this phase: call id -> tool name.
  if (!state.issued_calls) state.issued_calls = new Map();
  return state;
}

// Clears recordings. The model script and the id counter stay.
function resetRecordings(state) {
  state.mails = [];
  state.model_calls = 0;
  state.proxied_calls = 0;
  state.tools_seen = [];
  state.tools_called = [];
  state.tool_calls_issued = 0;
  state.tool_results = [];
  state.tool_result_log = [];
  state.stream_requested = false;
  state.starttls_attempted = false;
  state.tls_used = false;
  state.tls_error = null;
  state.request_model = null;
  state.proxy_error = null;
  state.proxy_error_fatal = false;
  state.service_calls = [];
  state.service_oversize = 0;
  state.model_call_log = [];
  state.seen_results = new Set();
  state.issued_calls = new Map();
  return state;
}

function observe(state) {
  return {
    mails: state.mails,
    model_calls: state.model_calls,
    proxied_calls: state.proxied_calls,
    tools_seen: state.tools_seen,
    tools_called: state.tools_called,
    tool_calls_issued: state.tool_calls_issued,
    tool_results: state.tool_results,
    tool_result_log: state.tool_result_log,
    stream_requested: state.stream_requested,
    starttls_attempted: state.starttls_attempted,
    tls_used: state.tls_used,
    tls_error: state.tls_error,
    request_model: state.request_model,
    proxy_error: state.proxy_error,
    proxy_error_fatal: state.proxy_error_fatal,
    service_calls: state.service_calls,
    service_oversize: state.service_oversize,
    model_call_log: state.model_call_log,
  };
}

module.exports = { createState, ensureState, resetRecordings, observe };
