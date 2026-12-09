// Development only: plays the frontend's part for the emailed sign-in link.
(function () {
  'use strict';

  var statusEl = document.getElementById('status');
  var detailsEl = document.getElementById('details');

  function show(status, details) {
    statusEl.textContent = status;
    detailsEl.textContent = details || '';
  }

  var token = new URLSearchParams(location.hash.slice(1)).get('token');
  // Drop the token from the address bar and history as soon as it has been read
  history.replaceState(null, '', location.pathname);

  if (!token) {
    show('This link is incomplete.');
    return;
  }

  fetch('/auth/login/confirm', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Protection': '1',
    },
    body: JSON.stringify({ token: token }),
    cache: 'no-store',
  }).then(
    function (response) {
      render(response.status);
    },
    function () {
      showUnreachable();
    },
  );

  function render(httpStatus) {
    if (httpStatus === 204) {
      show('You are signed in.');
    } else if (httpStatus === 400) {
      show(
        'This link is invalid, expired, or was already used. Sign in again.',
      );
    } else if (httpStatus === 401) {
      show('Sign-in could not be completed. Sign in again.');
    } else if (httpStatus === 429) {
      show('Too many attempts. Sign in again.');
    } else if (httpStatus === 502 || httpStatus === 504) {
      showUnreachable();
    } else {
      show('Sign-in failed (HTTP ' + httpStatus + ').');
    }
  }

  function showUnreachable() {
    show(
      'The sign-in service could not be reached. Try the link again later.',
    );
  }
})();
