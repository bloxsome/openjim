/**
 * The script a gym puts on its own website to show its enquiry form there:
 *   <script async src="https://…/embed.js" data-gym="the-gym"></script>
 * It adds a frame where the script stands, tells the form which page and campaign the
 * visitor came through, and keeps the frame as high as its content.
 */
const SCRIPT = `(function () {
  var script = document.currentScript;
  var gym = script && script.getAttribute('data-gym');
  if (!gym) return;
  var origin = new URL(script.src).origin;
  var query = new URLSearchParams({ embed: '1', referrer: location.origin + location.pathname });
  new URLSearchParams(location.search).forEach(function (value, key) {
    if (key.indexOf('utm_') === 0) query.set(key, value);
  });
  var frame = document.createElement('iframe');
  frame.src = origin + '/join/' + encodeURIComponent(gym) + '/enquire?' + query;
  frame.title = script.getAttribute('data-title') || 'Contact form';
  frame.style.cssText = 'width:100%;height:600px;border:0';
  addEventListener('message', function (event) {
    if (event.origin !== origin || event.source !== frame.contentWindow) return;
    var height = event.data && event.data.openjimHeight;
    if (typeof height === 'number' && height > 0 && height < 5000) frame.style.height = Math.ceil(height) + 'px';
  });
  script.parentNode.insertBefore(frame, script);
})();
`;

export const dynamic = 'force-static';

export const GET = () => new Response(SCRIPT, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
