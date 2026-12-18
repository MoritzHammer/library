local Device = require("device")
local ConfirmBox = require("ui/widget/confirmbox")
local DataStorage = require("datastorage")
local DocSettings = require("docsettings")
local InfoMessage = require("ui/widget/infomessage")
local LuaSettings = require("luasettings")
local NetworkMgr = require("ui/network/manager")
local UIManager = require("ui/uimanager")
local WidgetContainer = require("ui/widget/container/widgetcontainer")
local http = require("socket.http")
local https = require("ssl.https")
local json = require("json")
local logger = require("logger")
local ltn12 = require("ltn12")
local util = require("util")
local _ = require("gettext")

-- Neuere KOReader-Versionen haben MD5.sum entfernt, ältere kennen ffi/sha2 evtl. noch nicht.
local ok_sha2, sha2 = pcall(require, "ffi/sha2")
if not ok_sha2 or type(sha2) ~= "table" then sha2 = {} end
local md5sum = sha2.md5 or require("ffi/MD5").sum

-- Gemerkter Stand: gesendete Markierungen, offene Bücher, letzter Erfolg und Fehler.
local store
local function getStore()
    if not store then
        store = LuaSettings:open(DataStorage:getSettingsDir() .. "/library_highlights.lua")
    end
    return store
end

local PLUGIN_FILES = { "main.lua", "_meta.lua" }
local MAX_PENDING_PER_ROUND = 10

local LibraryHighlights = WidgetContainer:extend{
    name = "libraryhighlights",
    is_doc_only = false,
}

function LibraryHighlights:init()
    self.synced = getStore():readSetting("synced", {})
    self.pending = getStore():readSetting("pending", {})
    self.pending_task = function() self:sendPending() end
    self.ui.menu:registerToMainMenu(self)
end

function LibraryHighlights:onCloseWidget()
    UIManager:unschedule(self.pending_task)
end

local function show(text, timeout)
    UIManager:show(InfoMessage:new{ text = text, timeout = timeout })
end

function LibraryHighlights:pendingCount()
    local n = 0
    for _file in pairs(self.pending) do n = n + 1 end
    return n
end

function LibraryHighlights:statusText()
    local s = getStore()
    local ok_at, err = s:readSetting("last_ok"), s:readSetting("last_error")
    local lines = {
        ok_at and string.format(_("Zuletzt gesendet: %s"), os.date("%d.%m.%Y %H:%M", ok_at)) or _("Noch nichts gesendet."),
    }
    local open = self:pendingCount()
    if open > 0 then
        table.insert(lines, string.format(_("Offene Bücher: %d (werden beim nächsten Kontakt gesendet)"), open))
    end
    if err then
        table.insert(lines, string.format(_("Letzter Fehler: %s"), err))
    end
    table.insert(lines, string.format(_("Plugin-Version: %s"), self.version or "?"))
    return table.concat(lines, "\n")
end

function LibraryHighlights:addToMainMenu(menu_items)
    menu_items.library_highlights_sync = {
        text = _("Bibliothek"),
        sorting_hint = "tools",
        sub_item_table = {
            {
                text = _("Markierungen dieses Buchs senden"),
                enabled_func = function() return self.ui.document ~= nil end,
                callback = function() self:syncHighlights(true) end,
            },
            {
                text = _("Markierungen aller Bücher senden"),
                callback = function() self:confirmSendAll() end,
                separator = true,
            },
            {
                text_func = function()
                    local open = self:pendingCount()
                    return open > 0 and string.format(_("Status (%d offen)"), open) or _("Status")
                end,
                keep_menu_open = true,
                callback = function() show(self:statusText()) end,
            },
            {
                text_func = function()
                    local new = self:knownUpdate()
                    return new and string.format(_("Plugin aktualisieren (%s)"), new) or _("Nach Plugin-Update suchen")
                end,
                callback = function() self:checkForUpdate() end,
            },
        },
    }
end

local function filled(value)
    return type(value) == "string" and value ~= ""
end

-- Sucht die KOSync-Anmeldung. Der Speicherort haengt von der KOReader-Version ab:
--   1. laufendes KOSync-Plugin (auch wenn die Einstellungen noch nicht gespeichert sind)
--   2. settings/kosync.lua, Tabelle "settings" (seit Juni 2026)
--   3. settings.reader.lua, Tabelle "kosync" (seit Juli 2023)
--   4. settings.reader.lua, einzelne kosync_*-Werte (davor)
-- Gibt die Konfiguration zurueck oder nil und den Grund ("login" oder "server").
function LibraryHighlights:getKosyncConfig()
    local candidates = {}
    local function add(settings)
        if type(settings) == "table" then
            table.insert(candidates, settings)
        end
    end

    add(self.ui and self.ui.kosync and self.ui.kosync.settings)
    pcall(function()
        local file = LuaSettings:open(DataStorage:getSettingsDir() .. "/kosync.lua")
        add(file:readSetting("settings"))
    end)
    add(G_reader_settings:readSetting("kosync"))
    add({
        custom_server = G_reader_settings:readSetting("kosync_custom_server"),
        username = G_reader_settings:readSetting("kosync_username"),
        userkey = G_reader_settings:readSetting("kosync_userkey"),
    })

    local reason = "login"
    for _i, s in ipairs(candidates) do
        if filled(s.username) and filled(s.userkey) then
            if filled(s.custom_server) then
                return {
                    server = (s.custom_server:gsub("/+$", "")),
                    username = s.username,
                    userkey = s.userkey,
                }
            end
            reason = "server"
        end
    end
    return nil, reason
end

function LibraryHighlights:getDocumentHash()
    if not self.ui or not self.ui.document or not self.ui.document.file then
        return nil
    end
    if self.ui.doc_settings then
        local cached = self.ui.doc_settings:readSetting("partial_md5_checksum")
        if type(cached) == "string" and cached ~= "" then
            return cached
        end
    end
    local ok, digest = pcall(util.partialMD5, self.ui.document.file)
    if ok and type(digest) == "string" and digest ~= "" then
        return digest
    end
    return nil
end

function LibraryHighlights:getDocumentProps()
    local title = nil
    local authors = nil
    if self.ui and self.ui.doc_props then
        title = self.ui.doc_props.display_title or self.ui.doc_props.title
        authors = self.ui.doc_props.authors
    elseif self.ui and self.ui.document and self.ui.document.getProps then
        local ok, props = pcall(self.ui.document.getProps, self.ui.document)
        if ok and type(props) == "table" then
            title = props.title
            authors = props.authors
        end
    end
    if type(title) ~= "string" or title == "" then
        title = nil
    end
    if type(authors) ~= "string" or authors == "" then
        authors = nil
    end
    return title, authors
end

local function normalizePos(pos)
    if type(pos) == "string" and pos ~= "" then
        return pos
    end
    if type(pos) == "table" then
        local ok, encoded = pcall(json.encode, pos)
        if ok and type(encoded) == "string" then
            return encoded
        end
    end
    return nil
end

local function normalizePage(item)
    local p = item.pageno or item.page
    if type(p) == "number" then
        return tostring(p)
    end
    if type(p) == "string" and p ~= "" then
        return p
    end
    return nil
end

local function trimmed(text)
    return type(text) == "string" and (text:gsub("^%s+", ""):gsub("%s+$", "")) or ""
end

local function toHighlight(item, page)
    local text = trimmed(item.text)
    if text == "" then return nil end
    local pos0 = normalizePos(item.pos0)
    local dt = type(item.datetime) == "string" and item.datetime or nil
    return {
        text = text,
        note = type(item.note) == "string" and item.note or nil,
        chapter = type(item.chapter) == "string" and item.chapter or nil,
        page = page,
        pos0 = pos0,
        datetime = dt,
        external_id = md5sum((pos0 or "") .. "|" .. (dt or "") .. "|" .. text),
    }
end

-- annotations: neues Format, legacy: alte Tabelle "highlight" (Seite -> Liste).
local function collectHighlights(annotations, legacy)
    local out = {}
    if type(annotations) == "table" then
        for _i, item in ipairs(annotations) do
            -- Ohne "drawer" ist es ein Seiten-Lesezeichen, keine Markierung.
            if type(item) == "table" and item.drawer then
                table.insert(out, toHighlight(item, normalizePage(item)))
            end
        end
    elseif type(legacy) == "table" then
        for page_key, entries in pairs(legacy) do
            if type(entries) == "table" then
                for _i, item in ipairs(entries) do
                    if type(item) == "table" then
                        table.insert(out, toHighlight(item, tostring(item.pageno or page_key)))
                    end
                end
            end
        end
    end
    return out
end

-- Das gerade offene Buch.
function LibraryHighlights:currentDoc()
    local hash = self:getDocumentHash()
    if not hash then return nil end
    local ds = self.ui.doc_settings
    local annotations = self.ui.annotation and self.ui.annotation.annotations
    if type(annotations) ~= "table" and ds then
        annotations = ds:readSetting("annotations")
    end
    local title, authors = self:getDocumentProps()
    return {
        file = self.ui.document.file,
        hash = hash,
        title = title,
        authors = authors,
        highlights = collectHighlights(annotations, ds and ds:readSetting("highlight")),
    }
end

-- Ein geschlossenes Buch, gelesen aus seiner KOReader-Begleitdatei.
local function storedDoc(file)
    local ok, doc = pcall(function()
        if not DocSettings:hasSidecarFile(file) then return nil end
        local ds = DocSettings:open(file)
        local hash = ds:readSetting("partial_md5_checksum") or util.partialMD5(file)
        if not filled(hash) then return nil end
        local props = ds:readSetting("doc_props")
        if type(props) ~= "table" then props = {} end
        local title = props.display_title or props.title
        return {
            file = file,
            hash = hash,
            title = filled(title) and title or nil,
            authors = filled(props.authors) and props.authors or nil,
            highlights = collectHighlights(ds:readSetting("annotations"), ds:readSetting("highlight")),
        }
    end)
    if not ok then
        logger.warn("LibraryHighlights: cannot read sidecar for", file, doc)
        return nil
    end
    return doc
end

function LibraryHighlights:fingerprintHighlights(highlights)
    local parts = {}
    for _, h in ipairs(highlights) do
        table.insert(parts, table.concat({
            h.external_id or "",
            h.text or "",
            h.note or "",
            h.chapter or "",
            h.page or "",
        }, "\31"))
    end
    table.sort(parts)
    return md5sum(table.concat(parts, "\30"))
end

local function request(req)
    local chunks = {}
    req.sink = ltn12.sink.table(chunks)
    local client = req.url:sub(1, 8):lower() == "https://" and https or http
    local previous = client.TIMEOUT
    client.TIMEOUT = 10
    local ok, code = client.request(req)
    client.TIMEOUT = previous
    code = tonumber(code) or code
    return ok and type(code) == "number" and code >= 200 and code < 300, code, table.concat(chunks)
end

local function errorText(code)
    if code == 401 or code == 403 then return _("Anmeldung abgelehnt. Bitte KOSync neu anmelden.") end
    if code == 404 then return _("Server-Adresse stimmt nicht oder die Bibliothek ist zu alt.") end
    if type(code) == "number" then return string.format(_("Server meldet Fehler %d."), code) end
    return _("Server nicht erreichbar.")
end

-- Sendet ein Buch. Gibt die Antwort des Servers zurück oder nil und den Fehlertext.
function LibraryHighlights:sendDoc(cfg, doc)
    local ok_enc, payload = pcall(json.encode, {
        document = doc.hash,
        title = doc.title,
        authors = doc.authors,
        device = G_reader_settings:readSetting("device_name") or Device.model or "KOReader",
        highlights = doc.highlights,
    })
    if not ok_enc or type(payload) ~= "string" then
        logger.warn("LibraryHighlights: JSON encode failed")
        return nil, _("Markierungen konnten nicht gelesen werden.")
    end
    local ok, code, body = request{
        url = cfg.server .. "/syncs/highlights",
        method = "POST",
        headers = {
            ["content-type"] = "application/json",
            ["accept"] = "application/json",
            ["content-length"] = tostring(#payload),
            ["x-auth-user"] = cfg.username,
            ["x-auth-key"] = cfg.userkey,
        },
        source = ltn12.source.string(payload),
    }
    local s = getStore()
    if not ok then
        local err = errorText(code)
        logger.warn("LibraryHighlights: sync failed", tostring(code))
        s:saveSetting("last_error", err)
        return nil, err
    end
    local ok_dec, res = pcall(json.decode, body)
    if not ok_dec or type(res) ~= "table" then res = {} end
    if filled(res.plugin_version) then
        s:saveSetting("server_version", res.plugin_version)
    end
    s:saveSetting("last_ok", os.time())
    s:delSetting("last_error")
    if not res.unmatched then
        self.synced[doc.hash] = self:fingerprintHighlights(doc.highlights)
    end
    self.pending[doc.file] = nil
    return res
end

-- manual: mit Rückmeldung. Sonst still und nur bei geänderten Markierungen.
function LibraryHighlights:syncHighlights(manual)
    local cfg, reason = self:getKosyncConfig()
    if not cfg then
        if manual then
            show(reason == "server"
                and _("KOSync nutzt noch den Standard-Server. Bitte in KOReader unter Fortschrittssynchronisation die Server-Adresse deiner Bibliothek eintragen.")
                or _("Bitte zuerst in KOReader unter Fortschrittssynchronisation anmelden."))
        end
        return
    end
    local doc = self:currentDoc()
    if not doc then return end
    if #doc.highlights == 0 then
        if manual then show(_("Keine Markierungen in diesem Buch vorhanden.")) end
        return
    end
    if not manual and self.synced[doc.hash] == self:fingerprintHighlights(doc.highlights) then
        return
    end

    if not NetworkMgr:isOnline() then
        self.pending[doc.file] = true
        getStore():flush()
        if manual then show(_("Kein WLAN. Die Markierungen werden beim nächsten Kontakt gesendet.")) end
        return
    end

    local res, err = self:sendDoc(cfg, doc)
    if not res then self.pending[doc.file] = true end
    getStore():flush()
    if res and next(self.pending) then self:schedulePending() end
    if not manual then return end

    if not res then
        show(err .. "\n" .. _("Die Markierungen werden später erneut gesendet."))
    elseif res.unmatched then
        show(_("Das Buch wurde in deiner Bibliothek nicht gefunden."))
    else
        local text = string.format(_("Gesendet: %d neu, %d aktualisiert, %d unverändert."),
            tonumber(res.imported) or 0, tonumber(res.updated) or 0, tonumber(res.skipped) or 0)
        if res.created then
            text = text .. "\n" .. _("Das Buch fehlte in deiner Bibliothek und wurde dort angelegt.")
        end
        local new = self:knownUpdate()
        if new then
            text = text .. "\n" .. string.format(_("Plugin-Version %s ist verfügbar."), new)
        end
        show(text, 5)
    end
end

-- ─── Offene Bücher nachsenden ───

function LibraryHighlights:schedulePending()
    UIManager:unschedule(self.pending_task)
    UIManager:scheduleIn(5, self.pending_task)
end

function LibraryHighlights:sendPending()
    local cfg = self:getKosyncConfig()
    if not cfg or not next(self.pending) or not NetworkMgr:isOnline() then return end
    local files = {}
    for file in pairs(self.pending) do table.insert(files, file) end
    local current = self.ui and self.ui.document and self.ui.document.file
    for i, file in ipairs(files) do
        if i > MAX_PENDING_PER_ROUND then break end
        local doc
        if file == current then doc = self:currentDoc() else doc = storedDoc(file) end
        if not doc or #doc.highlights == 0 then
            self.pending[file] = nil
        elseif not self:sendDoc(cfg, doc) then
            break
        end
    end
    getStore():flush()
end

-- ─── Alle Bücher senden ───

function LibraryHighlights:confirmSendAll()
    local cfg = self:getKosyncConfig()
    if not cfg then
        show(_("Bitte zuerst in KOReader unter Fortschrittssynchronisation anmelden."))
        return
    end
    UIManager:show(ConfirmBox:new{
        text = _("Markierungen aller Bücher aus dem Verlauf senden?\n\nFehlt ein Buch in deiner Bibliothek, wird es dort ohne Datei angelegt."),
        ok_text = _("Senden"),
        ok_callback = function()
            if not NetworkMgr:isOnline() then
                show(_("Kein WLAN."))
                return
            end
            local info = InfoMessage:new{ text = _("Markierungen werden gesendet …") }
            UIManager:show(info)
            UIManager:forceRePaint()
            local text = self:sendAll(cfg)
            UIManager:close(info)
            show(text)
        end,
    })
end

function LibraryHighlights:sendAll(cfg)
    local seen, sent, unchanged, created, quotes = {}, 0, 0, 0, 0
    local failure
    local current = self.ui.document and self.ui.document.file
    for _i, item in ipairs(require("readhistory").hist) do
        local doc
        if item.file == current then doc = self:currentDoc() else doc = storedDoc(item.file) end
        if doc and #doc.highlights > 0 and not seen[doc.hash] then
            seen[doc.hash] = true
            if self.synced[doc.hash] == self:fingerprintHighlights(doc.highlights) then
                unchanged = unchanged + 1
            elseif failure then
                self.pending[doc.file] = true
            else
                local res, err = self:sendDoc(cfg, doc)
                if res then
                    sent = sent + 1
                    quotes = quotes + (tonumber(res.imported) or 0)
                    if res.created then created = created + 1 end
                else
                    failure = err
                    self.pending[doc.file] = true
                end
            end
        end
    end
    getStore():flush()
    local lines = { string.format(_("%d Bücher gesendet, %d neue Zitate, %d Bücher unverändert."), sent, quotes, unchanged) }
    if created > 0 then
        table.insert(lines, string.format(_("%d Bücher in der Bibliothek neu angelegt."), created))
    end
    if failure then
        table.insert(lines, string.format(_("Abgebrochen: %s Der Rest wird später gesendet."), failure))
    end
    return table.concat(lines, "\n")
end

-- ─── Plugin-Update über den eigenen Server ───

local function isNewer(a, b)
    local function parts(v)
        local out = {}
        for n in tostring(v):gmatch("%d+") do table.insert(out, tonumber(n)) end
        return out
    end
    local x, y = parts(a), parts(b)
    for i = 1, math.max(#x, #y) do
        local m, n = x[i] or 0, y[i] or 0
        if m ~= n then return m > n end
    end
    return false
end

function LibraryHighlights:knownUpdate()
    local v = getStore():readSetting("server_version")
    return filled(v) and self.version and isNewer(v, self.version) and v or nil
end

local function makeNonce()
    local f = io.open("/dev/urandom", "rb")
    local bytes = f and f:read(16)
    if f then f:close() end
    if bytes and #bytes == 16 then
        return (bytes:gsub(".", function(c) return string.format("%02x", c:byte()) end))
    end
    return md5sum(tostring(os.time()) .. tostring({}) .. tostring(math.random()))
end

-- KOReader prüft keine HTTPS-Zertifikate. Deshalb signiert der Server das Update mit dem
-- persönlichen Sync-Schlüssel. Der Schlüssel selbst wird für das Update nicht mitgeschickt.
function LibraryHighlights:fetchUpdate(cfg)
    if not sha2.hmac or not sha2.sha256 then
        return nil, _("Diese KOReader-Version kann das Update nicht prüfen. Bitte von Hand installieren.")
    end
    local nonce = makeNonce()
    local ok, code, body = request{
        url = cfg.server .. "/plugin?nonce=" .. nonce .. "&user=" .. util.urlEncode(cfg.username),
        method = "GET",
        headers = { ["accept"] = "application/json" },
    }
    if not ok then return nil, errorText(code) end
    local ok_dec, res = pcall(json.decode, body)
    if not ok_dec or type(res) ~= "table" or not filled(res.version) or type(res.files) ~= "table" then
        return nil, _("Unerwartete Antwort vom Server.")
    end
    local message = { nonce, res.version }
    for _i, name in ipairs(PLUGIN_FILES) do
        local content = res.files[name]
        if not filled(content) then return nil, _("Das Update ist unvollständig.") end
        table.insert(message, name .. ":" .. #content .. ":" .. content)
    end
    if sha2.hmac(sha2.sha256, cfg.userkey, table.concat(message, "\n")) ~= res.signature then
        return nil, _("Die Signatur des Updates stimmt nicht. Es wurde nichts installiert.")
    end
    return res
end

function LibraryHighlights:installUpdate(files)
    for _i, name in ipairs(PLUGIN_FILES) do
        local chunk = loadstring(files[name], name)
        local ok = chunk and util.writeToFile(files[name], self.path .. "/" .. name .. ".new", true)
        if not ok then
            for _j, n in ipairs(PLUGIN_FILES) do os.remove(self.path .. "/" .. n .. ".new") end
            return nil, _("Das Update konnte nicht gespeichert werden.")
        end
    end
    local done = {}
    for _i, name in ipairs(PLUGIN_FILES) do
        local target = self.path .. "/" .. name
        os.remove(target .. ".bak")
        local saved = os.rename(target, target .. ".bak")
        if not saved or not os.rename(target .. ".new", target) then
            if saved then os.rename(target .. ".bak", target) end
            -- Schon ersetzte Dateien zurückholen, damit nie zwei Versionen gemischt sind.
            for _j, n in ipairs(done) do
                os.remove(self.path .. "/" .. n)
                os.rename(self.path .. "/" .. n .. ".bak", self.path .. "/" .. n)
            end
            for _j, n in ipairs(PLUGIN_FILES) do os.remove(self.path .. "/" .. n .. ".new") end
            return nil, _("Das Update konnte nicht installiert werden. Die bisherige Version bleibt aktiv.")
        end
        table.insert(done, name)
    end
    return true
end

function LibraryHighlights:checkForUpdate()
    local cfg = self:getKosyncConfig()
    if not cfg then
        show(_("Bitte zuerst in KOReader unter Fortschrittssynchronisation anmelden."))
        return
    end
    if not NetworkMgr:isOnline() then
        show(_("Kein WLAN."))
        return
    end
    local res, err = self:fetchUpdate(cfg)
    if not res then
        show(err)
        return
    end
    getStore():saveSetting("server_version", res.version)
    getStore():flush()
    if not isNewer(res.version, self.version or "0") then
        show(string.format(_("Das Plugin ist aktuell (%s)."), self.version or "?"), 3)
        return
    end
    UIManager:show(ConfirmBox:new{
        text = string.format(_("Plugin von %s auf %s aktualisieren?"), self.version or "?", res.version),
        ok_text = _("Installieren"),
        ok_callback = function()
            local ok, install_err = self:installUpdate(res.files)
            if not ok then
                show(install_err)
            elseif UIManager.askForRestart then
                UIManager:askForRestart(_("Plugin aktualisiert. KOReader jetzt neu starten?"))
            else
                show(_("Plugin aktualisiert. Bitte KOReader neu starten."))
            end
        end,
    })
end

-- ─── Ereignisse ───

function LibraryHighlights:onFlushSettings()
    if self.ui.document then self:syncHighlights(false) end
end

function LibraryHighlights:onCloseDocument()
    self:syncHighlights(false)
end

function LibraryHighlights:onKOSyncPushProgress()
    self:syncHighlights(false)
end

function LibraryHighlights:onNetworkConnected()
    if next(self.pending) then self:schedulePending() end
end

return LibraryHighlights
