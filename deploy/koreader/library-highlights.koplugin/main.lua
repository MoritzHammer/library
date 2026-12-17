local Device = require("device")
local InfoMessage = require("ui/widget/infomessage")
local NetworkMgr = require("ui/network/manager")
local UIManager = require("ui/uimanager")
local WidgetContainer = require("ui/widget/container/widgetcontainer")
local http = require("socket.http")
local https = require("ssl.https")
local json = require("json")
local logger = require("logger")
local ltn12 = require("ltn12")
local socket = require("socket")
local util = require("util")
local _ = require("gettext")

-- Neuere KOReader-Versionen haben MD5.sum entfernt, aeltere kennen ffi/sha2 evtl. noch nicht.
local ok_sha2, sha2 = pcall(require, "ffi/sha2")
local md5sum = ok_sha2 and type(sha2) == "table" and sha2.md5 or require("ffi/MD5").sum

local LibraryHighlights = WidgetContainer:extend{
    name = "libraryhighlights",
    is_doc_only = true,
}

function LibraryHighlights:init()
    self.last_synced_hash = {}
    self.ui.menu:registerToMainMenu(self)
end

function LibraryHighlights:addToMainMenu(menu_items)
    menu_items.library_highlights_sync = {
        text = _("Markierungen jetzt an Bibliothek senden"),
        sorting_hint = "tools",
        callback = function()
            self:syncHighlights(true)
        end,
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
        local LuaSettings = require("luasettings")
        local DataStorage = require("datastorage")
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

function LibraryHighlights:collectHighlights()
    local out = {}
    local raw_list = nil

    if self.ui and self.ui.annotation and type(self.ui.annotation.annotations) == "table" then
        raw_list = self.ui.annotation.annotations
    elseif self.ui and self.ui.doc_settings then
        local anns = self.ui.doc_settings:readSetting("annotations")
        if type(anns) == "table" then
            raw_list = anns
        end
    end

    if type(raw_list) == "table" then
        for _, item in ipairs(raw_list) do
            -- Ohne "drawer" ist es ein Seiten-Lesezeichen, keine Markierung.
            if type(item) == "table" and item.drawer then
                local text = item.text
                if type(text) == "string" then
                    text = text:gsub("^%s+", ""):gsub("%s+$", "")
                else
                    text = ""
                end
                if text ~= "" then
                    local note = type(item.note) == "string" and item.note or nil
                    local chapter = type(item.chapter) == "string" and item.chapter or nil
                    local page = normalizePage(item)
                    local pos0 = normalizePos(item.pos0)
                    local dt = type(item.datetime) == "string" and item.datetime or nil
                    local ext_seed = (pos0 or "") .. "|" .. (dt or "") .. "|" .. text
                    local ext_id = md5sum(ext_seed)
                    table.insert(out, {
                        text = text,
                        note = note,
                        chapter = chapter,
                        page = page,
                        pos0 = pos0,
                        datetime = dt,
                        external_id = ext_id,
                    })
                end
            end
        end
    elseif self.ui and self.ui.doc_settings then
        -- Fallback for older KOReader highlight table format (page -> array of highlights)
        local legacy = self.ui.doc_settings:readSetting("highlight")
        if type(legacy) == "table" then
            for page_key, entries in pairs(legacy) do
                if type(entries) == "table" then
                    for _, item in ipairs(entries) do
                        if type(item) == "table" and type(item.text) == "string" then
                            local text = item.text:gsub("^%s+", ""):gsub("%s+$", "")
                            if text ~= "" then
                                local note = type(item.note) == "string" and item.note or nil
                                local chapter = type(item.chapter) == "string" and item.chapter or nil
                                local page = tostring(item.pageno or page_key)
                                local pos0 = normalizePos(item.pos0)
                                local dt = type(item.datetime) == "string" and item.datetime or nil
                                local ext_seed = (pos0 or "") .. "|" .. (dt or "") .. "|" .. text
                                local ext_id = md5sum(ext_seed)
                                table.insert(out, {
                                    text = text,
                                    note = note,
                                    chapter = chapter,
                                    page = page,
                                    pos0 = pos0,
                                    datetime = dt,
                                    external_id = ext_id,
                                })
                            end
                        end
                    end
                end
            end
        end
    end

    return out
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

function LibraryHighlights:postJson(url, cfg, payload_str)
    local response_chunks = {}
    local req = {
        url = url,
        method = "POST",
        headers = {
            ["content-type"] = "application/json",
            ["accept"] = "application/json",
            ["content-length"] = tostring(#payload_str),
            ["x-auth-user"] = cfg.username,
            ["x-auth-key"] = cfg.userkey,
        },
        source = ltn12.source.string(payload_str),
        sink = ltn12.sink.table(response_chunks),
    }

    local is_https = url:sub(1, 8):lower() == "https://"
    local ok, code
    if is_https then
        https.TIMEOUT = 10
        ok, code = https.request(req)
    else
        http.TIMEOUT = 10
        ok, code = http.request(req)
    end
    local body = table.concat(response_chunks)
    return ok, code, body
end

function LibraryHighlights:syncHighlights(manual)
    local cfg, reason = self:getKosyncConfig()
    if not cfg then
        if manual then
            local text = _("Bitte zuerst in KOReader unter Fortschrittssynchronisation anmelden.")
            if reason == "server" then
                text = _("KOSync nutzt noch den Standard-Server. Bitte in KOReader unter Fortschrittssynchronisation die Server-Adresse deiner Bibliothek eintragen.")
            end
            UIManager:show(InfoMessage:new{ text = text })
        end
        return
    end

    local doc_hash = self:getDocumentHash()
    if not doc_hash then
        return
    end

    local highlights = self:collectHighlights()
    if #highlights == 0 then
        if manual then
            UIManager:show(InfoMessage:new{
                text = _("Keine Markierungen in diesem Buch vorhanden."),
            })
        end
        return
    end

    local fp = self:fingerprintHighlights(highlights)
    if not manual and self.last_synced_hash[doc_hash] == fp then
        return
    end

    if not NetworkMgr:isOnline() then
        if manual then
            UIManager:show(InfoMessage:new{
                text = _("Keine Netzwerkverbindung fuer den Highlight-Sync."),
            })
        end
        return
    end

    local title, authors = self:getDocumentProps()
    local device_name = G_reader_settings:readSetting("device_name") or Device.model or "KOReader"
    local payload = {
        document = doc_hash,
        title = title,
        authors = authors,
        device = device_name,
        highlights = highlights,
    }
    local ok_enc, encoded = pcall(json.encode, payload)
    if not ok_enc or type(encoded) ~= "string" then
        logger.warn("LibraryHighlights: JSON encode failed")
        return
    end

    local endpoint = cfg.server .. "/syncs/highlights"
    local ok_req, status_code, resp_body = self:postJson(endpoint, cfg, encoded)
    if ok_req and tonumber(status_code) and tonumber(status_code) >= 200 and tonumber(status_code) < 300 then
        self.last_synced_hash[doc_hash] = fp
        logger.dbg("LibraryHighlights: synced highlights for", doc_hash)
        if manual then
            local msg = _("Markierungen synchronisiert.")
            local ok_dec, parsed = pcall(json.decode, resp_body)
            if ok_dec and type(parsed) == "table" then
                msg = string.format(
                    _("Markierungen synchronisiert: %d neu, %d aktualisiert, %d unveraendert."),
                    tonumber(parsed.imported) or 0,
                    tonumber(parsed.updated) or 0,
                    tonumber(parsed.skipped) or 0
                )
            end
            UIManager:show(InfoMessage:new{ text = msg, timeout = 3 })
        end
    else
        logger.warn("LibraryHighlights: sync failed", tostring(status_code), tostring(resp_body))
        if manual then
            UIManager:show(InfoMessage:new{
                text = string.format(_("Highlight-Sync fehlgeschlagen (HTTP %s)."), tostring(status_code or "?")),
            })
        end
    end
end

function LibraryHighlights:onFlushSettings()
    self:syncHighlights(false)
end

function LibraryHighlights:onCloseDocument()
    self:syncHighlights(false)
end

function LibraryHighlights:onKOSyncPushProgress()
    self:syncHighlights(false)
end

return LibraryHighlights
