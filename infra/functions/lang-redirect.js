// CloudFront Function (cloudfront-js-2.0, viewer-request) — AD-3, INV-1.
//
// - Files (last path segment contains a dot, e.g. /_astro/x.css, /favicon.svg) go to S3 unchanged.
// - Paths with a language prefix (/de/..., /en/...) get "index.html" appended to the directory;
//   without the trailing slash they are redirected (301) to the same path with slash.
// - The admin (AD-21, German only) has no language prefix: /admin is redirected (301) to /admin/, every
//   other path below /admin/ without a dot is served as /admin/index.html (the page routes in the browser).
// - Every other path is redirected (302) into a language: first the cookie "lang",
//   otherwise the Accept-Language tag with the highest q ("de..." -> German, else English).
//
// Keep this file free of exports and modern syntax that cloudfront-js-2.0 does not support.
// The slug pairs must match site/src/i18n.ts (checked by infra/test/lang-redirect.test.ts).

var SLUGS = {
  de: {
    imprint: 'impressum',
    privacy: 'datenschutz',
    'enterprise-architecture': 'enterprise-architektur',
    checkout: 'kasse',
    confirmation: 'bestaetigung',
    terms: 'agb',
    item: 'artikel',
    group: 'gruppe',
  },
  en: {
    impressum: 'imprint',
    datenschutz: 'privacy',
    'enterprise-architektur': 'enterprise-architecture',
    kasse: 'checkout',
    bestaetigung: 'confirmation',
    agb: 'terms',
    artikel: 'item',
    gruppe: 'group',
  },
};

function redirect(statusCode, location) {
  return {
    statusCode: statusCode,
    statusDescription: statusCode === 301 ? 'Moved Permanently' : 'Found',
    headers: {
      location: { value: location },
      'cache-control': { value: statusCode === 301 ? 'max-age=3600' : 'no-store' },
    },
  };
}

function queryString(querystring) {
  var parts = [];
  for (var key in querystring) {
    var entry = querystring[key];
    var values = entry.multiValue ? entry.multiValue : [entry];
    for (var i = 0; i < values.length; i++) {
      var value = values[i].value;
      parts.push(value === '' || value === undefined ? key : key + '=' + value);
    }
  }
  return parts.length ? '?' + parts.join('&') : '';
}

function preferredLang(request) {
  var cookie = request.cookies && request.cookies.lang;
  if (cookie && (cookie.value === 'de' || cookie.value === 'en')) {
    return cookie.value;
  }
  var header = request.headers['accept-language'];
  if (!header || !header.value) {
    return 'en';
  }
  var best = '';
  var bestQ = -1;
  var tags = header.value.split(',');
  for (var i = 0; i < tags.length; i++) {
    var params = tags[i].trim().split(';');
    var tag = params[0].trim().toLowerCase();
    if (!tag) {
      continue;
    }
    var q = 1;
    for (var j = 1; j < params.length; j++) {
      var param = params[j].replace(/\s+/g, '').toLowerCase();
      if (param.indexOf('q=') === 0) {
        q = parseFloat(param.substring(2));
        if (isNaN(q)) {
          q = 0;
        }
      }
    }
    if (q > bestQ) {
      best = tag;
      bestQ = q;
    }
  }
  return bestQ > 0 && (best === 'de' || best.indexOf('de-') === 0) ? 'de' : 'en';
}

function handler(event) {
  var request = event.request;
  var uri = request.uri;
  var segments = uri.split('/');
  var last = segments[segments.length - 1];

  if (last.indexOf('.') !== -1) {
    return request;
  }

  var qs = queryString(request.querystring);
  var first = segments[1];
  if (first === 'admin') {
    if (segments.length === 2) {
      return redirect(301, '/admin/' + qs);
    }
    request.uri = '/admin/index.html';
    return request;
  }
  if (first === 'de' || first === 'en') {
    if (uri.charAt(uri.length - 1) !== '/') {
      return redirect(301, uri + '/' + qs);
    }
    request.uri = uri + 'index.html';
    return request;
  }

  var lang = preferredLang(request);
  var rest = segments.slice(1).filter(function (s) {
    return s !== '';
  });
  // Translate every segment, e.g. /shop/kasse/ -> /en/shop/checkout/ (INV-8).
  for (var i = 0; i < rest.length; i++) {
    if (Object.prototype.hasOwnProperty.call(SLUGS[lang], rest[i])) {
      rest[i] = SLUGS[lang][rest[i]];
    }
  }
  var location = '/' + lang + '/' + (rest.length ? rest.join('/') + '/' : '');
  return redirect(302, location + qs);
}
