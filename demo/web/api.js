// The API of the static demo: lambda/hide_my_email.py as the page sees it,
// over the examples of seed/seed.json. No mail is behind it: a message that a
// visitor writes goes to the log of their browser and nowhere else.
(function () {
  "use strict";

  const { site, serve, ApiError, iso, hex, sha256 } = window.StaticDemo;

  const DOMAIN = "hide.example.com";
  const FORWARD_TO = "you@example.com";
  const MAX_ALIASES = 100;
  const MAX_TOKENS = 20;
  const MAX_RELAYS = 200;
  const PAGE = 50;
  const CODE_LENGTH = 12;
  const RESERVED = ["noreply", "postmaster", "abuse", "hostmaster", "webmaster", "bounce", "mailer-daemon"];
  const ALIAS = /^[a-z0-9](?:[a-z0-9._-]{0,38}[a-z0-9])?$/;
  const EMAIL = /^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,}$/;
  const RELAY = /^[a-z0-9_]+_([a-z2-7]{12})$/;

  const ADJECTIVES = (
    "amber bold brave bright brisk calm clever cool crisp daring eager early fair fancy fast fresh gentle glad golden " +
    "grand green happy honest humble jolly keen kind late lively lucky mellow merry mild misty modest noble polite " +
    "proud quick quiet rapid rare ready royal rustic silent silver simple sleek smart snowy solid steady sunny swift " +
    "tidy true vivid warm wild wise witty young zesty"
  ).split(" ");
  const NOUNS = (
    "anchor apple arrow badger beacon birch breeze brook cactus canyon cedar cliff cloud comet coral crane delta dune " +
    "eagle ember falcon fern field fjord forest fox garden glacier harbor hawk heron hill island lake lantern maple " +
    "meadow moon moss nest oak ocean orchid otter owl pebble pine planet prairie rain raven reef river rock sail shore " +
    "sky spruce star stone summit tide valley willow"
  ).split(" ");

  const ERRORS = {
    alias_exists: "This address already exists",
    alias_not_found: "Address not found",
    not_found: "Not found",
    bad_active: "active must be true or false",
    bad_signing: "signing must be true or false",
    nothing_to_change: "Nothing to change",
    address_required: "An email address is needed",
    message_not_found: "Message not found",
    relay_not_found: "No such reply address",
    bad_local: "Address name: Latin letters, digits, dot, hyphen and underscore, up to 40 characters; role names (noreply, postmaster…), the r- prefix and an ending like a reply address (_ and 12 characters) are taken",
    bad_comment_type: "The comment must be text",
    comment_too_long: "The comment is longer than 500 characters",
    bad_sender_name_type: "The sender name must be text",
    bad_sender_name: "Sender name: up to 100 characters, no @, quotes or angle brackets",
    bad_forward: "The forwarding address must be an email address",
    forward_loop: "Mail cannot be forwarded to an address of this same domain",
    limit_reached: "The limit of this installation is reached; delete something first",
    bad_token_name: "Key name: up to 100 characters of text",
    token_not_found: "API key not found",
    bad_domain: "Unknown domain",
    bad_recipient: "The recipient must be an email address outside the alias domains",
    bad_name: "Name: up to 100 characters, no @, quotes or angle brackets",
    bad_subject: "Subject: text on one line, up to 300 characters",
    bad_text: "The message must be text, up to 100,000 characters",
  };
  const fail = (status, code) => { throw new ApiError(status, code, ERRORS[code]); };

  const now = () => iso(new Date());
  // Draws again until the byte fits the list (256 items at most): every item is equally likely.
  const pick = (list) => {
    let index;
    do [index] = crypto.getRandomValues(new Uint8Array(1)); while (index >= list.length);
    return list[index];
  };
  const bytesOf = (text) => new TextEncoder().encode(text);
  const base64 = (bytes) => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));

  // Addresses ------------------------------------------------------------------

  // The code of a conversation: the same one the Lambda gives it.
  async function replyCode(local, sender) {
    const digest = await sha256(`${local}\n${sender.toLowerCase()}`);
    const bits = Array.from(digest, (byte) => byte.toString(2).padStart(8, "0")).join("");
    return Array.from({ length: CODE_LENGTH }, (_, index) => "abcdefghijklmnopqrstuvwxyz234567"[parseInt(bits.slice(index * 5, index * 5 + 5), 2)]).join("");
  }

  function relayAddress(sender, code) {
    const readable = sender.toLowerCase().replace("@", "_at_").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")
      .slice(0, 64 - CODE_LENGTH - 1).replace(/_+$/, "") || "r";
    return `${readable}_${code}@${DOMAIN}`;
  }

  function relayCode(value) {
    const local = String(value || "").trim().toLowerCase().split("@")[0];
    if (local.startsWith("r-")) return local.slice(2) || null;
    const match = RELAY.exec(local);
    return match ? match[1] : null;
  }

  // Input ------------------------------------------------------------------------

  function cleanLocal(value) {
    const local = String(value).trim().toLowerCase();
    if (!ALIAS.test(local) || RESERVED.includes(local) || relayCode(local)) fail(400, "bad_local");
    return local;
  }

  function cleanComment(value) {
    if (value === null || value === undefined) return "";
    if (typeof value !== "string") fail(400, "bad_comment_type");
    if (value.trim().length > 500) fail(400, "comment_too_long");
    return value.trim();
  }

  function cleanName(value, code) {
    if (value === null || value === undefined || value === "") return "";
    if (typeof value !== "string") fail(400, code === "bad_name" ? code : "bad_sender_name_type");
    const name = value.split(/\s+/).filter(Boolean).join(" ");
    if (name.length > 100 || /[@<>"]/.test(name) || /[\u0000-\u0008\u000a-\u001f]/.test(value)) fail(400, code);
    return name;
  }

  function cleanForward(value) {
    if (!value) return "";
    const address = String(value).trim().toLowerCase();
    if (!EMAIL.test(address)) fail(400, "bad_forward");
    if (address.split("@")[1] === DOMAIN) fail(400, "forward_loop");
    return address;
  }

  function cleanRecipient(value) {
    const address = String(value || "").trim().toLowerCase();
    if (!EMAIL.test(address) || address.split("@")[1] === DOMAIN) fail(400, "bad_recipient");
    return address;
  }

  function cleanSubject(value) {
    if (!value) return "";
    if (typeof value !== "string" || value.length > 300 || /[\r\n]/.test(value)) fail(400, "bad_subject");
    return value.trim();
  }

  // Data ----------------------------------------------------------------------------

  // The text of an HTML message, as the Lambda takes it out.
  function htmlText(markup) {
    const blocks = ["BR", "P", "DIV", "TR", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "TABLE", "BLOCKQUOTE", "HR"];
    const read = (node) => {
      if (node.nodeType === Node.TEXT_NODE) return node.data.replace(/\s+/g, " ");
      if (["SCRIPT", "STYLE", "HEAD", "TITLE"].includes(node.nodeName)) return "";
      const text = Array.from(node.childNodes, read).join("");
      return blocks.includes(node.nodeName) ? `\n${text}\n` : text;
    };
    return read(new DOMParser().parseFromString(markup, "text/html").body)
      .split("\n").map((line) => line.trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  function person(value) {
    const match = /^(.*?)\s*<([^>]+)>$/.exec(value);
    return match ? { name: match[1], address: match[2].toLowerCase() } : { name: "", address: value.toLowerCase() };
  }

  const messageId = (moment) => new Date(moment).toISOString().replace(/[-:.]/g, "") + "-" + hex(4);

  async function seed(start) {
    const ago = (minutes) => new Date(start - (minutes || 0) * 60000);
    const data = { aliases: {}, relays: {}, messages: [], tokens: [], signing: true };
    site.seed.aliases.forEach((entry) => {
      const created = iso(ago(entry.created_minutes_ago));
      data.aliases[entry.local] = {
        local: entry.local, comment: entry.comment || "", active: entry.active !== false, created_at: created, updated_at: created,
        forward_to: entry.forward_to || "", sender_name: entry.sender_name || "", forwarded: 0, last_at: "",
      };
    });
    for (const entry of [...site.seed.messages].sort((a, b) => b.minutes_ago - a.minutes_ago)) {
      const moment = ago(entry.minutes_ago);
      const alias = data.aliases[entry.alias];
      const sender = person(entry.from);
      const code = await replyCode(entry.alias, sender.address);
      const text = entry.html ? htmlText(entry.html) : entry.text || "";
      const own = `${entry.alias}@${DOMAIN}`;
      const out = entry.direction === "out";
      data.relays[code] = { code, alias: entry.alias, sender: sender.address, name: sender.name, updated_at: iso(moment) };
      data.messages.unshift({
        id: messageId(moment), at: iso(moment), direction: out ? "out" : "in", alias: entry.alias, code,
        relay: relayAddress(sender.address, code),
        from_name: out ? alias.sender_name : sender.name, from_address: out ? own : sender.address,
        to_name: out ? sender.name : "", to_address: out ? sender.address : own,
        delivered_to: out ? sender.address : alias.forward_to || FORWARD_TO,
        subject: entry.subject || "", spam: Boolean(entry.spam), text,
        size: 620 + bytesOf(entry.html || text).length + (entry.attachments || []).reduce((sum, file) => sum + 240 + bytesOf(file.content).length, 0),
        attachments: (entry.attachments || []).map(({ name, type, content }) => ({ name, type, content })),
      });
      if (!out) {
        alias.forwarded += 1;
        alias.last_at = iso(moment);
      }
    }
    return data;
  }

  function existing(data, local) {
    return data.aliases[String(local || "").toLowerCase()] || fail(404, "alias_not_found");
  }

  const publicAlias = (item) => ({
    ...item, domain: DOMAIN, address: `${item.local}@${DOMAIN}`, destination: item.forward_to || FORWARD_TO,
  });

  const publicRelay = (item) => ({ ...item, relay: relayAddress(item.sender, item.code), address: `${item.alias}@${DOMAIN}` });

  const publicToken = ({ token, ...item }) => item;

  function publicMessage({ text, attachments, code, ...item }) {
    return { ...item, alias: `${item.alias}@${DOMAIN}` };
  }

  function readMessage(item) {
    const named = (name, address) => (name ? `${name} <${address}>` : address);
    return {
      ...publicMessage(item),
      headers: {
        From: named(item.from_name, item.from_address), To: named(item.to_name, item.to_address),
        Date: new Date(item.at).toUTCString(), Subject: item.subject,
      },
      text: item.text,
      attachments: item.attachments.map((file, index) => {
        const bytes = bytesOf(file.content);
        return { index, name: file.name, type: file.type, size: bytes.length, url: `data:application/octet-stream;base64,${base64(bytes)}` };
      }),
      missing: false,
    };
  }

  function findMessages(data, query) {
    const alias = (query.get("alias") || "").trim().toLowerCase().split("@")[0];
    const text = (query.get("q") || "").trim().toLowerCase();
    const code = relayCode(text);
    return data.messages.filter((item) => (!alias || item.alias === alias) && (!text || (code && item.code === code)
      || [item.from_name, item.from_address, item.to_name, item.to_address, item.delivered_to, item.subject, item.relay, `${item.alias}@${DOMAIN}`]
        .join("\n").toLowerCase().includes(text)));
  }

  function createAlias(data, body) {
    const local = body.local ? cleanLocal(body.local) : "";
    const item = {
      local, comment: cleanComment(body.comment), active: true, created_at: now(), updated_at: now(),
      forward_to: cleanForward(body.forward_to), sender_name: cleanName(body.sender_name, "bad_sender_name"), forwarded: 0, last_at: "",
    };
    if (body.domain && String(body.domain).trim().toLowerCase() !== DOMAIN) fail(400, "bad_domain");
    if (Object.keys(data.aliases).length >= MAX_ALIASES) fail(429, "limit_reached");
    while (!item.local || (!local && data.aliases[item.local])) {
      item.local = `${pick(ADJECTIVES)}-${pick(NOUNS)}-${10 + (parseInt(hex(2), 16) % 90)}`;
    }
    if (data.aliases[item.local]) fail(409, "alias_exists");
    data.aliases[item.local] = item;
    return publicAlias(item);
  }

  function changeAlias(data, local, body) {
    const changes = {};
    if ("comment" in body) changes.comment = cleanComment(body.comment);
    if ("forward_to" in body) changes.forward_to = cleanForward(body.forward_to);
    if ("sender_name" in body) changes.sender_name = cleanName(body.sender_name, "bad_sender_name");
    if ("active" in body) {
      if (typeof body.active !== "boolean") fail(400, "bad_active");
      changes.active = body.active;
    }
    if (!Object.keys(changes).length) fail(400, "nothing_to_change");
    return publicAlias(Object.assign(existing(data, local), changes, { updated_at: now() }));
  }

  async function addRelay(data, alias, address, name) {
    const code = await replyCode(alias.local, address);
    if (!data.relays[code] && Object.keys(data.relays).length >= MAX_RELAYS) fail(429, "limit_reached");
    const found = data.relays[code] || {};
    data.relays[code] = { code, alias: alias.local, sender: address, name: name || found.name || "", updated_at: now() };
    return publicRelay(data.relays[code]);
  }

  // Looks like the key of an alias; signs nothing and says so.
  async function signingKey(data, alias) {
    if (!data.signing) fail(404, "not_found");
    const digest = await sha256(`static demo\n${alias.local}`);
    const fingerprint = Array.from(digest.slice(0, 20), (byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
    return {
      fingerprint,
      user_id: `${alias.local}@${DOMAIN}`,
      created_at: alias.created_at,
      key: `-----BEGIN PGP PUBLIC KEY BLOCK-----\nComment: Made-up key of the static demo, not a real one\n\n${base64(digest)}\n-----END PGP PUBLIC KEY BLOCK-----\n`,
      wkd: "/demo/wkd.txt",
    };
  }

  // What a new message leaves in the log; it goes to nobody.
  async function sendNew(data, body) {
    const alias = existing(data, body.alias);
    const to = cleanRecipient(body.to);
    const subject = cleanSubject(body.subject);
    if (typeof body.text !== "string" || body.text.length > 100000) fail(400, "bad_text");
    const relay = await addRelay(data, alias, to, "");
    const at = new Date();
    const item = {
      id: messageId(at), at: iso(at), direction: "out", alias: alias.local, code: relay.code, relay: relay.relay,
      from_name: alias.sender_name, from_address: relay.address, to_name: relay.name, to_address: to, delivered_to: to,
      subject, spam: false, text: body.text, size: 620 + bytesOf(body.text).length, attachments: [],
    };
    data.messages.unshift(item);
    return { id: item.id, to, relay: relay.relay };
  }

  async function createToken(data, body, owner) {
    let name = body.name;
    if (name === null || name === undefined || name === "") name = "API";
    if (typeof name !== "string" || !name.trim() || name.trim().length > 100) fail(400, "bad_token_name");
    if (data.tokens.length >= MAX_TOKENS) fail(429, "limit_reached");
    const item = { id: hex(6), name: name.split(/\s+/).filter(Boolean).join(" "), created_by: owner, created_at: now(), last_used_at: "" };
    data.tokens.unshift(item);
    return { ...item, token: "hme" + hex(24) };
  }

  // Routes ---------------------------------------------------------------------------

  async function handle({ method, path, parts, query, body }, data) {
    const route = `${method} /${parts.map((part, index) => (index === 1 && path !== "/settings/pgp" ? ":id" : part)).join("/")}`;
    const id = parts[1];
    switch (route) {
      case "GET /me":
        return {
          email: site.email, domain: DOMAIN, domains: [DOMAIN], forward_to: FORWARD_TO,
          production: true, mail: true, pgp: { signing: data.signing },
        };
      case "GET /version":
        return {
          version: site.version, repository: site.repository, url: `https://github.com/${site.repository}/releases`,
          latest: site.version, newer: [], checked_at: now(), error: null,
        };
      case "PUT /settings/pgp":
        if (typeof body.signing !== "boolean") fail(400, "bad_signing");
        data.signing = body.signing;
        return { signing: data.signing };
      case "GET /aliases": {
        const items = Object.values(data.aliases).sort((a, b) => b.created_at.localeCompare(a.created_at)).map(publicAlias);
        const addresses = [...new Set([FORWARD_TO, ...items.map((item) => item.destination)])].sort();
        return { items, destinations: Object.fromEntries(addresses.map((address) => [address, "verified"])), production: true };
      }
      case "POST /aliases":
        return [201, createAlias(data, body)];
      case "PATCH /aliases/:id":
        return changeAlias(data, id, body);
      case "DELETE /aliases/:id":
        delete data.aliases[existing(data, id).local];
        return { deleted: id.toLowerCase() };
      case "GET /aliases/:id/key":
        return signingKey(data, existing(data, id));
      case "GET /aliases/:id/relays": {
        const { local } = existing(data, id);
        return { items: Object.values(data.relays).filter((item) => item.alias === local).sort((a, b) => a.sender.localeCompare(b.sender)).map(publicRelay) };
      }
      case "GET /relays/:id":
        return publicRelay(data.relays[relayCode(id)] || fail(404, "relay_not_found"));
      case "POST /relays": {
        const alias = existing(data, body.alias);
        return [201, await addRelay(data, alias, cleanRecipient(body.address), cleanName(body.name, "bad_name"))];
      }
      case "DELETE /relays/:id": {
        const code = relayCode(id);
        if (!data.relays[code]) fail(404, "relay_not_found");
        delete data.relays[code];
        return { deleted: code };
      }
      case "GET /tokens":
        return { items: data.tokens.map(publicToken) };
      case "POST /tokens":
        return [201, await createToken(data, body, site.email)];
      case "DELETE /tokens/:id":
        if (!data.tokens.some((item) => item.id === id)) fail(404, "token_not_found");
        data.tokens = data.tokens.filter((item) => item.id !== id);
        return { deleted: id };
      case "GET /messages": {
        const found = findMessages(data, query);
        const start = found.findIndex((item) => item.id === query.get("cursor")) + 1;
        const items = found.slice(start, start + PAGE);
        return { items: items.map(publicMessage), cursor: found.length > start + PAGE ? items[PAGE - 1].id : "" };
      }
      case "POST /messages":
        return [201, await sendNew(data, body)];
      case "DELETE /messages": {
        const gone = new Set(findMessages(data, query));
        data.messages = data.messages.filter((item) => !gone.has(item));
        return { deleted: gone.size };
      }
      case "GET /messages/:id":
        return readMessage(data.messages.find((item) => item.id === id) || fail(404, "message_not_found"));
      case "DELETE /messages/:id":
        if (!data.messages.some((item) => item.id === id)) fail(404, "message_not_found");
        data.messages = data.messages.filter((item) => item.id !== id);
        return { deleted: 1 };
      case "DELETE /session":
        return { ok: true };
      default:
        return fail(404, "not_found");
    }
  }

  serve({ seed, handle });
})();
