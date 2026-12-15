// ==UserScript==
// @name         JVChat Premium FORK by Rand0max
// @description  Outil de discussion instantanée pour les forums de Jeuxvideo.com
// @author       Blaff & Rand0max
// @namespace    JVChatPremium
// @license      MIT
// @version      0.4.0
// @match        http://*.jeuxvideo.com/forums/42-*
// @match        https://*.jeuxvideo.com/forums/42-*
// @match        http://*.jeuxvideo.com/forums/1-*
// @match        https://*.jeuxvideo.com/forums/1-*
// @grant        GM.getResourceText
// @grant        GM_getResourceText
// @grant        GM_addStyle
// @grant        GM.xmlHttpRequest
// @grant        GM_xmlhttpRequest
// @connect      jeuxvideo.com
// @require      https://cdn.jsdelivr.net/npm/fflate/umd/index.js
// @resource     JVCHAT_CSS https://raw.githubusercontent.com/Rand0max/jvchat-fork/refs/heads/master/jvchat-premium.css
// @downloadURL  https://github.com/Rand0max/jvchat-fork/raw/refs/heads/master/JVChat_Premium.user.js
// @updateURL    https://github.com/Rand0max/jvchat-fork/raw/refs/heads/master/JVChat_Premium.user.js
// @run-at       document-end
// ==/UserScript==


/*
API : les développeurs peuvent créer des "plugins" pour JVChat à l'aide d'un système d'évènements.
Cela permet par exemple à un deuxième userscript de modifier les messages au moment où ils sont
ajoutés par JVChat, afin que chacun puisse personnaliser son affichage et ajouter de nouvelles
fonctionnalités.

Pour cela, il suffit d'écouter l'évènement "jvchat:newmessage". Celui-ci est émis chaque fois
qu'un novueau message est ajouté, il contient l'identifiant dudit message à récupérer dans le DOM
via le data-attribut "jvchat-id". L'attribut event.detail.isHistory est mis à "true" quand il s'agit
d'un message précédent, chargé en remontant le fil. Un message qui mentionne ou cite le compte
connecté porte la classe "jvchat-mentioned".

Il existe aussi l'évènement "jvchat:activation" qui est émis une seule fois : à l'initialisation
lorsque le topic pass en mode "JVChat" après appui sur le bouton.

L'évènement "jvchat:activated" qui est émis une seule fois : après l'initialisation
lorsque les messages sont chargés.

Il existe enfin l'évènement "jvchat:postmessage". Celui-ci est émis chaque fois qu'un message est posté par l'utilisateur actuel.
Il contient l'identifiant du message, le contenu du message, et l'auteur du message.

Exemple pour cacher les messages qui contiennent certains mot-clefs:

    // my_plugin.user.js
    let keywords = ["foobar", "barbaz"]

    addEventListener("jvchat:newmessage", function(event) {
        // L'id du message est stocké dans event.detail.id
        // L'attribut event.detail.isEdit est mis à "true" s'il s'agit d'un message édité
        let message = document.querySelector(`.jvchat-message[jvchat-id="${event.detail.id}"]`);
        let text = message.querySelector(".txt-msg").textContent;
        for (let keyword of keywords) {
            if (text.includes(keyword)) {
                message.style.display = "none";
                return;
            }
        }
    });

*/

let freshHash = undefined;
let freshDeletionHash = undefined;
let freshForm = undefined;
let freshPayload = undefined;
let firstMessageId = undefined;
let firstMessageDate = undefined;
let lastEditionTime = {};  // id => [timestamp, edition, deleted]
let reportUrls = {};  // id => URL de signalement du message (action "report" du payload)
// Clé du site pour le captcha Turnstile, reprise du script de JVC (forum.js)
let turnstileSiteKey = "0x4AAAAAABAHP5fVxXWpnUZa";
let messagesByPage = {};
let userConnected = undefined;
// Depuis novembre 2026, Cloudflare répond 429 quand les pages de topic sont rafraîchies trop souvent
// en XHR. Le rythme d'origine n'est donc conservé que si les requêtes passent par le gestionnaire
// de scripts (option "Requêtes rapides"), sinon JVChat reste sur les intervalles éco.
let fastUpdateIntervals = [2, 3, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 10, 10, 10, 10, 10, 10, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 30, 30, 30, 30, 30, 30, 30, 30, 60];
let ecoUpdateIntervals = [10, 12, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 20, 20, 20, 20, 20, 20, 25, 25, 25, 25, 25, 25, 25, 25, 25, 25, 25, 25, 35, 35, 35, 35, 35, 35, 35, 35, 60];
let transisitions = [0, 0, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 13, 13, 13, 13, 13, 13, 13, 13, 13, 13, 13, 13, 19, 19, 19, 19, 19, 19, 19, 19, 31];
let updateIntervalIdx = 2;
let updateIntervalMax = ecoUpdateIntervals.length - 1;
let hiddenUpdateInterval = 30000;
let lastUpdateTimestamp = 0;
let fastTransportBroken = false;
let rateLimitedUntil = 0;
let rateLimitHits = 0;
let rateLimitCooldown = 60000;
let rateLimitMaxCooldown = 600000;
let nextUpdateTimestamp = 0;
let manualRefreshMinDelay = 3000;
let unseenMessages = 0;
let maxDisplayedMessages = 100;
// Messages précédents : prochaine page antérieure à charger (undefined tant que le fil n'est pas
// initialisé, 0 quand le début du topic est affiché)
let nextHistoryPage = undefined;
let historyLoading = false;
let historyFailed = false;
let lastHistoryTimestamp = 0;
let historyMinDelay = 3000;
let historyScrollThreshold = 200;
let lastMainScrollTop = 0;
// Mentions et citations du compte connecté : dates de ses messages vus dans le fil (pour reconnaître
// les citations qui n'indiquent pas le pseudo), messages arrivés sans avoir été vus, dans l'ordre,
// et mention arrivée depuis que l'onglet est en arrière-plan
let ownMessageDates = new Set();
let unreadMentions = [];
let mentionWhileHidden = false;
// Le fil de départ est affiché : les messages qui arrivent ensuite sont des nouveautés
let threadInitialized = false;
// Suivi du défilement pour keepBottomOnResize : le fil était-il en bas, et position de référence
// (non arrondie) quand il ne l'était pas
let mainWasDown = true;
let mainScrollAnchor = 0;
let urlToHistory = undefined;
let editReturnFocus = false;
let autoStartDelay = 300;
let isLocked = false;
let isError = false;
let isAlert = false;
let isReduced = true;
let nbNewMessage = 0;
let topicNbMessages = 0;
let favicon = undefined;
let faviconLoaded = false;
let faviconTextWhenLoaded = "";
let currentUser = { notif: undefined, mp: undefined, author: undefined, avatar: undefined };
let currentTopicTitle = undefined;
let turboActivated = false;
let turboDateActivated = undefined;
let turboWarnTimeoutId = -1;
let turboDateSessions = [];
let refreshDegraded = false;
let refreshDegradedTimeoutId = -1;
let timeoutedDates = [];
let sondageChoices = undefined;
let surveyAjaxToken = undefined;
let urlToFetch = undefined;
let urlToRefreshInfos = undefined;
let urlToCheckEdited = undefined;
let currentFetchedPage = 1;
let currentTimeoutId = -1;
let shouldCheckEdited = false;
let checkEditedInterval = 30000;
let postingMessage = false;
let fetchingMessages = false;
let leavingTopic = false;
let storageKey = "jvchat-premium-configuration";
let autoStartOffKey = "jvchat-premium-autostart-off";
let resumeKey = "jvchat-premium-resume";
let ringBell = undefined;
let configuration = undefined;

function defaultConfig() {
    return {
        default_reduced: false,
        turbo_delay: 500,
        max_width: 100,
        sidebar_width: 0,
        hide_alerts: false,
        play_sound: false,
        mention_pill: true,
        load_images: false,
        hide_mosaic: false,
        hide_risibank: true,
        fast_requests: false,
        auto_start: false,
        turbo_alerted: false,
        sound: "data:audio/mp3;base64, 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KZ+4/J4hhPMbxk9uZlkvh6/jLtS6T9noZlleNzM1apGt+7CwkdfONPpLpNT0rivtF6d5JRejlihnmuTMIf3OWsl7KKKapZHQ3IBmnFlUchyHaOIzN+Syuo2SUVYPlNqCn+n4xG78SrR1lD/QTSyWlcKHJychjdSVSWMwDAM3EY7Rf/////4vzXlEEQJGHKsO7LsZ6U2J2PwPQf/////wNDUARKBH5g6tXeyKSKCcnRpY3DcYAAEAAAMEoLwyQhqjAOAaMLkNqt00SR7TGnEwMCcLkwGAN/0YLQF4kEeYBQBxgMgDf5zDxADC4wy5TXmbBm6JJimNECMEY0V/+ZUKbI8RFS75hwiwRgQhhQ3//mSGBgiSmIDAYQ8RaowYaYQy///4FAgIFCFcICDBAACE//uSxO0AK+Iu+xnsAAT7PuBXPaAAsrSBICGWxf///q8USLIIaMqLIIUF1n1hhHpwYQrd////69i6hehbyJiOCcatiVjSXVaU3Fpsebiy2x/////+jW3RSxAe2JliKcPPIim67osRh10V2u7ALDWcx1hv///////DiG7T48oOzeXsjTHhtmap3fdFMdYWZaysLddlhtaIrlpqFlMSp//////////3Hh1Qdf8HMPUvasytPttG5svXpBLO1LJlr//////7WYlRuzEotEYCfqZiTvX4k5UPRJynekxBTUUzLjEwMKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqkxBTUUzLjEwMKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqv/7ksQ5A8AAAaQcAAAgAAA0gAAABKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqo="
    };
}

function saveConfig() {
    let config = JSON.stringify(configuration);
    localStorage.setItem(storageKey, config);
}

function loadConfig() {
    let config = JSON.parse(localStorage.getItem(storageKey) || "{}");
    for (let key in config) {
        if (Object.prototype.hasOwnProperty.call(config, key) && Object.prototype.hasOwnProperty.call(configuration, key)) {
            configuration[key] = config[key];
        }
    }
}

function getTimestamp() {
    return new Date().getTime();
}

function escapeHtml(str, isAttribute) {
    str = str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    if (isAttribute) {
        str = str.replace(/"/g, "&quot;").replace(/'/g, "&#039;");
    }
    return str;
}

function getForm(doc) {
    let form = doc.querySelector('#bloc-formulaire-forum > form');
    if (!form) {
        const forms = document.querySelectorAll('form');
        form = forms[forms.length - 1]; // fallback to last form on the page
    }
    return form;
}

function getHash(doc) {
    let hash = doc.querySelector("#ajax_hash_liste_messages")
    if (hash) {
        return hash.getAttribute("value");
    }
    // Fallback: extract from payload
    let payload = getPayload(doc);
    if (payload && payload.ajaxToken) {
        return payload.ajaxToken;
    }
    return undefined;
}

function getDeletionHash(doc) {
    let hash = doc.querySelector("#ajax_hash_moderation_forum")
    if (hash) {
        return hash.getAttribute("value");
    }
    // Fallback: extract from payload
    let payload = getPayload(doc);
    if (payload && payload.topicActions && payload.topicActions.deleteMessageUrl) {
        let match = payload.topicActions.deleteMessageUrl.match(/ajax_hash=([a-f0-9]+)/i);
        if (match) return match[1];
    }
    return undefined;
}

function getJvcHash(type = "liste_messages") {
    if (type === "liste_messages" && typeof freshHash !== 'undefined') {
        return freshHash;
    }
    if (type === "moderation_forum" && typeof freshDeletionHash !== 'undefined') {
        return freshDeletionHash;
    }
    const hashElement = document.querySelector(`#ajax_hash_${type}`);
    if (hashElement) return hashElement.value;
    // Fallback: extract from payload
    if (type === "liste_messages") {
        return getHash(document);
    } else if (type === "moderation_forum") {
        return getDeletionHash(document);
    }
    return undefined;
}

// Raison du verrouillage dans le payload : un tableau vide quand le topic est ouvert, sinon un
// objet de la forme { post: { prefix: "Sujet fermé pour la raison suivante : ", message: "..." } }
function getLockReason(lockReason) {
    if (typeof lockReason === "string") {
        return lockReason.trim();
    }
    if (!lockReason || typeof lockReason !== "object") {
        return "";
    }
    if (typeof lockReason.message === "string") {
        return lockReason.message.trim();
    }
    for (let key of Object.keys(lockReason)) {
        let reason = key === "prefix" ? "" : getLockReason(lockReason[key]);
        if (reason !== "") {
            return reason;
        }
    }
    return "";
}

// Raison du verrouillage du topic ("" si elle n'est pas donnée), undefined si le topic est ouvert
function getTopicLocked(elem, payload) {
    // Old structure
    let lock = elem.getElementsByClassName("message-lock-topic")[0];
    if (lock !== undefined) {
        return lock.getElementsByTagName("span")[0].textContent.trim();
    }
    // New structure : payload de la page reçue, à défaut le dernier payload connu
    let forum = (payload || getActivePayload() || {}).forum;
    if (forum && forum.isForumReadOnly) {
        return getLockReason(forum.lockReason);
    }
    return undefined;
}

function getTopicError(elem) {
    let error = elem.getElementsByClassName("img-erreur")[0];
    if (error === undefined) {
        return error;
    }
    return `Le topic présente une erreur: ${error.getAttribute("alt")}`;
}

function autoHideTurnstileErrorMessages() {
    const captchaContainers = document.querySelectorAll('.js-captcha');
    captchaContainers.forEach(container => {
        const observer = new MutationObserver((mutationsList) => {
            for (const mutation of mutationsList) {
                if (mutation.type === 'childList' || mutation.type === 'characterData' || mutation.type === 'subtree') {
                    const childDivs = Array.from(container.children).filter(el => el.tagName === 'DIV');
                    if (childDivs.length >= 2) {
                        const turnstileWidgetDiv = childDivs[childDivs.length - 1];
                        if (turnstileWidgetDiv && turnstileWidgetDiv.textContent.includes("[Cloudflare Turnstile]")) {
                            turnstileWidgetDiv.style.display = 'none';
                        }
                    }
                }
            }
        });

        observer.observe(container, {
            childList: true,
            subtree: true,
            characterData: true
        });
    });
}

function parseSondage(elem, payload) {
    // Priority: extract from payload (most reliable, always has percentages and vote count)
    try {
        let p = payload || freshPayload || getForumPayload();
        if (p && p.survey && p.survey.hasSurvey && p.survey.data) {
            if (p.survey.ajaxToken) {
                surveyAjaxToken = p.survey.ajaxToken;
            }
            let surveyData = p.survey.data;
            let intitule = surveyData.title || "";
            let answered = surveyData.hasVoted || false;
            let results = [];
            let responses = surveyData.responses || surveyData.answers || [];
            for (let r of responses) {
                results.push({
                    response: r.text || r.label || "",
                    pourcent: r.percentage || 0,
                    sondageId: surveyData.id,
                    responseId: r.id
                });
            }
            let votes = surveyData.totalResponses || surveyData.totalVotes || 0;
            return { answered: answered, intitule: intitule, results: results, votes: votes };
        }
    } catch { /* ignore */ }

    // Fallback: Old DOM structure
    let blocSondage = elem.getElementsByClassName("bloc-sondage")[0];
    if (blocSondage) {
        let intitule = blocSondage.getElementsByClassName("intitule-sondage")[0].textContent;
        let answered = !!(blocSondage.getElementsByClassName("result-pourcent")[0]);

        let choix = blocSondage.getElementsByClassName("tab-choix")[0].getElementsByTagName("tr");
        let results = [];

        if (answered) {
            for (let ch of choix) {
                let pourcent = parseInt(ch.getElementsByClassName("pourcent")[0].innerHTML.trim().split(" ")[0]);
                let response = ch.getElementsByClassName("reponse")[0].textContent.trim();
                results.push({ response: response, pourcent: pourcent });
            }
        } else {
            for (let ch of choix) {
                let btnResponse = ch.getElementsByClassName("btn-sondage-reponse")[0];
                let response = btnResponse.textContent.trim();
                let sondageId = btnResponse.getAttribute("data-id-sondage");
                let responseId = btnResponse.getAttribute("data-id-reponse");
                results.push({ response: response, sondageId: sondageId, responseId: responseId });
            }
        }

        let votes = parseInt(blocSondage.getElementsByClassName("pied-result")[0].innerHTML.trim().split(" ")[0]);
        return { answered: answered, intitule: intitule, results: results, votes: votes };
    }

    // Fallback: New DOM structure (#forums-topic-survey > .surveyResults)
    let surveyBlock = elem.querySelector ? elem.querySelector("#forums-topic-survey .surveyResults, .surveyResults") : null;
    if (!surveyBlock && elem.getElementById) {
        let container = elem.getElementById("forums-topic-survey");
        if (container) surveyBlock = container.querySelector(".surveyResults");
    }
    if (surveyBlock) {
        let titleEl = surveyBlock.querySelector(".surveyResults__title");
        let intitule = titleEl ? titleEl.textContent.trim() : "";
        let results = [];
        let answered = false;

        let resultItems = surveyBlock.querySelectorAll(".surveyResults__resultItem");
        if (resultItems.length > 0) {
            answered = true;
            for (let item of resultItems) {
                let textEl = item.querySelector(".surveyResults__resultText");
                let pctEl = item.querySelector(".surveyResults__percentage");
                let response = textEl ? textEl.textContent.trim() : "";
                let pourcent = pctEl ? parseInt(pctEl.textContent) || 0 : 0;
                results.push({ response: response, pourcent: pourcent });
            }
        } else {
            let choixItems = surveyBlock.querySelectorAll(".surveyResults__result");
            for (let item of choixItems) {
                let response = item.textContent.trim();
                results.push({ response: response, pourcent: 0, sondageId: null, responseId: null });
            }
        }

        let countEl = surveyBlock.querySelector(".surveyResults__count");
        let votes = countEl ? parseInt(countEl.textContent) || 0 : 0;
        return { answered: answered, intitule: intitule, results: results, votes: votes };
    }

    return null;
}

function tryCatch(func) {
    function wrapped(optArg) {
        try {
            func(optArg);
        } catch (err) {
            let message = `Une erreur est survenue dans JVChat Premium: '${err.message}' (function '${func.name}', line ${err.lineNumber})`;
            console.error("===== JVCHAT ERROR =====");
            console.error(message)
            console.error(err);
            console.error("========================");
            try {
                addAlertbox("danger", message);
            } catch {
                alert(message);
            }
        }
    }
    return wrapped;
}

function toggleTextarea() {
    isReduced = !isReduced;
    configuration["default_reduced"] = isReduced;
    saveConfig();

    let isDown = isScrollDown();
    //document.querySelector(".messageEditor__buttonEdit").classList.toggle("jvchat-hide");
    document.getElementById("jvchat-enlarge")?.classList.toggle("jvchat-hide");
    document.getElementById("jvchat-reduce")?.classList.toggle("jvchat-hide");
    document.getElementById("jvchat-post")?.classList.toggle("jvchat-hide");
    document.getElementById("bloc-formulaire-forum").classList.toggle("jvchat-reduced");

    setTextareaHeight();

    if (isDown) {
        setScrollDown();
    }
}

function parseURL(url) {
    let regex = /^(.*?)(\/\d+-\d+-\d+-)(\d+)(-\d+-\d+-\d+-)(.*?)(\.htm)(.*)$/i;
    let [_, domain, ids, page, nums, title, htm, anchor] = url.match(regex);
    return { domain: domain, ids: ids, page: page, nums: nums, title: title, htm: htm, anchor: anchor };
}

function buildURL(dict) {
    return `${dict.domain}${dict.ids}${dict.page}${dict.nums}${dict.title}${dict.htm}${dict.anchor}`;
}

function getForum(document) {
    let links = document.querySelectorAll(".spreadContainer nav.breadcrumb > a");
    let title = "";
    let forumLink = "";

    for (let i = links.length - 1; i >= 0; i--) {
        forumLink = links[i];
        title = forumLink.textContent.trim();
        if (title.startsWith("Forum ")) {
            break;
        }
    }

    return { href: forumLink.getAttribute("href"), title: title.replace("Forum ", "") };
}

function getLastPage(document) {
    // New structure: pagination with .pagination__button--last
    let lastPageLink = document.querySelector(".pagination__button--last");
    if (lastPageLink) {
        let href = lastPageLink.getAttribute("href");
        if (href) {
            let match = href.match(/\/forums\/\d+-\d+-\d+-(\d+)-/);
            if (match) return parseInt(match[1]);
        }
    }
    // Fallback: old structure
    let blocPages = document.getElementsByClassName("bloc-liste-num-page")[0];
    if (blocPages) {
        let spans = blocPages.getElementsByTagName("span");
        let lastPage = 1;
        for (let span of spans) {
            let page = parseInt(span.textContent.trim());
            if (!isNaN(page) && page > lastPage) {
                lastPage = page;
            }
        }
        return lastPage;
    }

    // New structure fallback: scan every pagination link/item for the highest page number.
    // This handles cases where .pagination__button--last is absent (e.g. on the last page)
    // or when JVC omits it on intermediate pages.
    let maxPage = 1;
    let paginationEls = document.querySelectorAll(
        ".pagination__button, .pagination__item, .pagination__dropdownList a, .pagination__dropdownList span"
    );
    for (let el of paginationEls) {
        let href = el.getAttribute && el.getAttribute("href");
        if (href) {
            let m = href.match(/\/forums\/\d+-\d+-\d+-(\d+)-/);
            if (m) {
                let n = parseInt(m[1]);
                if (!isNaN(n) && n > maxPage) maxPage = n;
                continue;
            }
        }
        let txt = (el.textContent || "").trim();
        if (/^\d+$/.test(txt)) {
            let n = parseInt(txt);
            if (!isNaN(n) && n > maxPage) maxPage = n;
        }
    }
    if (maxPage > 1) {
        return maxPage;
    }

    // Last resort: current page is the last page (topic has only one page)
    let current = document.querySelector(".pagination__item--current");
    if (current) return parseInt(current.textContent.trim()) || 1;
    return 1;
}

function indexPayloadMessages(payload) {
    let byId = {};
    let list = payload && Array.isArray(payload.listMessage) ? payload.listMessage : [];
    for (let message of list) {
        if (message && message.id !== undefined) {
            byId[message.id] = message;
        }
    }
    return byId;
}

// Rôle de l'auteur ("admin", "moderator" ou "") : JVC le porte par une classe sur le pseudo
function getAuthorRole(elem) {
    if (!elem) {
        return "";
    }
    let classes = elem.classList;
    if (classes.contains("messageUser__label--admin") || classes.contains("text-admin")) {
        return "admin";
    }
    if (classes.contains("messageUser__label--moderator") || classes.contains("text-modo")) {
        return "moderator";
    }
    return "";
}

function parseMessage(elem, payloadMessages) {
    // New JVC structure: div.messageUser#message-XXXXXXX
    let isNewStructure = elem.classList.contains("messageUser");

    if (isNewStructure) {
        let authorElem = elem.querySelector(".messageUser__label");
        let author = authorElem ? authorElem.textContent.trim() : "";
        let role = getAuthorRole(authorElem);

        let blacklisted = false;

        let avatarElem = elem.querySelector(".avatar__image");
        let avatar = avatarElem ? avatarElem.getAttribute("src") : undefined;

        let dateElem = elem.querySelector(".messageUser__date");
        let date = dateElem ? dateElem.textContent.trim() : "";

        let content = elem.querySelector(".messageUser__msg");
        if (content) {
            content.classList.add("txt-msg");
        }

        let id = parseInt(elem.id.replace("message-", ""));

        let editedElem = elem.querySelector(".messageUser__dateEdit");
        let edited = undefined;
        if (editedElem) {
            let msgEdited = editedElem.textContent.trim();
            let match = msgEdited.match(/Message édité le .*? à (.*?) par/i);
            if (match) edited = match[1];
        }

        // Signalement : proposé seulement si JVC l'autorise pour ce message (action "report" du
        // payload), et traité par la fenêtre de JVChat (voir openReport). Le lien mène au message en
        // vue classique : il sert de repli (clic molette, fenêtre impossible à ouvrir).
        let signalerHTML = "";
        let payloadMessage = payloadMessages ? payloadMessages[id] : undefined;
        let reportAction = payloadMessage && payloadMessage.actions ? payloadMessage.actions.report : undefined;
        if (reportAction) {
            if (typeof reportAction.url === "string" && reportAction.url !== "") {
                // L'URL est signée et datée : elle est rafraîchie à chaque lecture de la page
                reportUrls[id] = reportAction.url;
            }
            signalerHTML = `<a class="jvchat-picto jvchat-signal" href="${getMessagePermalink(id)}" target="_blank" rel="noopener" title="Signaler"></a>`;
        }
        if (role === "" && payloadMessage && ["admin", "moderator"].includes(payloadMessage.publishedAuthorRole)) {
            role = payloadMessage.publishedAuthorRole;
        }

        return {
            author: author,
            role: role,
            dateString: date,
            date: parseDate(date),
            avatar: avatar,
            edited: edited,
            id: id,
            content: content,
            blacklisted: blacklisted,
            signaler: signalerHTML
        };
    }

    // Legacy JVC structure fallback
    let conteneurs = elem.getElementsByClassName("conteneur-message");
    let conteneur = conteneurs[conteneurs.length - 1];

    let author = conteneur.getElementsByClassName("bloc-pseudo-msg")[0].textContent.trim();
    let role = getAuthorRole(conteneur.getElementsByClassName("bloc-pseudo-msg")[0]);

    let blacklisted = conteneurs[0].classList.contains("conteneur-message-blacklist");

    let avatar = conteneur.getElementsByClassName("user-avatar-msg")[0];
    if (avatar !== undefined) {
        avatar = avatar.getAttribute("data-src");
    }

    let date = conteneur.getElementsByClassName("bloc-date-msg")[0].textContent.trim();

    let content = conteneur.getElementsByClassName("txt-msg")[0];

    let id = parseInt(elem.getAttribute("data-id"));

    let edited = elem.getElementsByClassName("info-edition-msg")[0];

    if (edited !== undefined) {
        let msgEdited = edited.textContent.trim();
        edited = msgEdited.match(/Message édité le .*? à (.*?) par/i)[1];
    }

    let signalerHTML = "";
    const options = elem.getElementsByClassName("bloc-options-msg")[0];
    if (options) {
        let signalElem = options.querySelector(".picto-msg-exclam");
        if (signalElem) {
            let jvChatSignalElem = signalElem.cloneNode(true);
            jvChatSignalElem.classList.toggle("jvchat-picto", true);
            jvChatSignalElem.classList.add("jvchat-signal");
            signalerHTML = jvChatSignalElem.outerHTML;
        }
    }

    return {
        author: author,
        role: role,
        dateString: date,
        date: parseDate(date),
        avatar: avatar,
        edited: edited,
        id: id,
        content: content,
        blacklisted: blacklisted,
        signaler: signalerHTML
    };
}

function queryFirst(elem, selectors) {
    for (let selector of selectors) {
        let found = elem.querySelector(selector);
        if (found) {
            return found;
        }
    }
    return null;
}

function parseHeaderCounter(elem) {
    // data-val peut valoir "9+" depuis le header de novembre 2026
    let value = elem ? parseInt(elem.getAttribute("data-val"), 10) : NaN;
    return Number.isFinite(value) ? value : 0;
}

function parseUserInfo(elem) {
    const disconnected = { author: undefined, avatar: undefined, mp: undefined, notif: undefined };

    // Header de novembre 2026 : les compteurs MP / notifications sont des onglets du menu du compte
    // (#header-account-tab-pm, #header-account-tab-notif). Ancien header : .headerAccount__pm / __notif.
    let account = elem.querySelector(".headerAccount--user");
    let accountMp = queryFirst(elem, ["#header-account-tab-pm", ".js-header-mp", ".headerAccount__pm"]);
    if (!account && !accountMp) {
        return disconnected;
    }

    // Le bloc "Connexion" d'un visiteur déconnecté porte aussi .headerAccount__pseudo : on se limite au compte
    let scope = account || elem;
    let authorBox = scope.querySelector(".headerAccount__pseudo");
    let author = authorBox ? authorBox.textContent.trim() : "";
    if (author === "") {
        return disconnected;
    }

    let accountNotif = queryFirst(elem, ["#header-account-tab-notif", ".js-header-notif", ".headerAccount__notif"]);

    let avatar = undefined;
    let avatarBox = scope.querySelector(".headerAccount__avatar");
    if (avatarBox) {
        let match = avatarBox.style.backgroundImage.match(/url\((['"]?)(.*?)\1\)/);
        let src = match ? match[2] : avatarBox.getAttribute("src");
        if (src) {
            avatar = src.replace("/avatar-md/", "/avatar/");
        }
    }

    return { author: author, avatar: avatar, mp: parseHeaderCounter(accountMp), notif: parseHeaderCounter(accountNotif) };
}

function getPage(elem) {
    // New structure
    let pageActive = elem.querySelector(".pagination__item--current");
    if (pageActive) {
        return parseInt(pageActive.textContent.trim()) || 1;
    }
    // Old structure fallback
    let pageActiveOld = elem.getElementsByClassName("page-active")[0];
    let page = 1;
    if (pageActiveOld !== undefined) {
        page = parseInt(pageActiveOld.textContent.trim());
    }
    return page;
}

function parseTopicInfo(elem) {
    // New structure
    let titleElem = elem.querySelector(".titleMessagesUsers__title");
    if (!titleElem) {
        titleElem = elem.querySelector("#bloc-title-forum");
    }
    let title = titleElem ? titleElem.textContent.trim() : "";

    let connectedElem = elem.querySelector(".userCount__number");
    if (!connectedElem) {
        connectedElem = elem.getElementsByClassName("nb-connect-fofo")[0];
    }
    let connected = connectedElem ? parseInt(connectedElem.textContent.trim()) : 0;

    // New structure fallback: read from payload (forumInfo.header.btnVal)
    if (!connected) {
        try {
            let payload = getPayload(elem);
            let panels = payload && payload.sidebar && payload.sidebar.panels;
            if (Array.isArray(panels)) {
                for (let panel of panels) {
                    if (panel && panel.header && typeof panel.header.btnVal === "number") {
                        connected = panel.header.btnVal;
                        break;
                    }
                }
            }
            if (!connected && payload && payload.forumInfo && payload.forumInfo.header) {
                connected = parseInt(payload.forumInfo.header.btnVal) || connected;
            }
        } catch (e) { /* ignore */ }
    }

    let lastPage = getLastPage(elem);
    let page = getPage(elem);
    return { title: title, connected: connected, lastPage: lastPage, page: page };
}

function fixMessage(elem) {
    let jvcares = Array.from(elem.getElementsByClassName("JvCare"));
    for (let jvcare of jvcares) {
        let a = document.createElement("a");
        a.setAttribute("target", "_blank");
        a.setAttribute("href", jvCake(jvcare.getAttribute("class")));
        a.innerHTML = jvcare.innerHTML;
        jvcare.outerHTML = a.outerHTML;
    }
    // Activate lazy-loaded images that JVC's JS would normally handle
    let lazyBgImages = Array.from(elem.querySelectorAll(".js-lazy[data-src-background]"));
    for (let lazy of lazyBgImages) {
        let src = lazy.getAttribute("data-src-background");
        if (!src) continue;
        lazy.style.backgroundImage = `url("${src}")`;
    }
    let lazyImgElements = Array.from(elem.querySelectorAll("img.js-lazy[data-src]"));
    for (let lazy of lazyImgElements) {
        let src = lazy.getAttribute("data-src");
        if (!src) continue;
        lazy.setAttribute("src", src);
    }
    let togglableQuotes = Array.from(elem.querySelectorAll("blockquote > blockquote"));
    for (let togglableQuote of togglableQuotes) {
        if (togglableQuote.classList.contains("message__blockquote")) {
            // Nouvelle structure : le CSS de JVC replie les citations de 2e niveau. Le bouton qui les
            // déplie est ajouté par React sur le site, il est donc absent du HTML reçu par JVChat.
            let grandParent = togglableQuote.parentElement.parentElement;
            let isSecondLevel = !(grandParent && grandParent.closest("blockquote"));
            if (isSecondLevel && !togglableQuote.querySelector(":scope > .message__collapsedQuote")) {
                let collapseButton = document.createElement("button");
                collapseButton.type = "button";
                collapseButton.classList.add("message__collapsedQuote");
                togglableQuote.insertBefore(collapseButton, togglableQuote.firstChild);
            }
            continue;
        }
        // Ancienne structure
        let toggleButton = document.createElement("div");
        toggleButton.classList.add("nested-quote-toggle-box");
        togglableQuote.insertBefore(toggleButton, togglableQuote.firstChild);
        // The click event is bound in the "dontScrollOnExpand()" function
    }
}

function jvCake(cls) {
    let base16 = '0A12B34C56D78E9F', lien = '', s = cls.split(' ')[1];
    for (let i = 0; i < s.length; i += 2) {
        lien += String.fromCharCode(base16.indexOf(s.charAt(i)) * 16 + base16.indexOf(s.charAt(i + 1)));
    }
    return lien;
}

function detectMosaic(elem) {
    let imagesShack = elem.querySelectorAll(".img-shack, .message__urlImg");
    if (imagesShack.length < 4) {
        return;
    }
    let mosaics = {};
    let regex1 = /^.+\/(?:[0-9]+-)+[0-9]{1,2}-([a-z0-9]+)\.\w+$/i;
    let regex2 = /^.+\/(?:[0-9]+-)+row-[0-9]+-col-[0-9](?:-[0-9]+)?\.\w+$/i;
    for (let image of imagesShack) {
        let src = image.src || image.getAttribute("data-src") || image.getAttribute("data-src-mini");
        if (!src) {
            continue;
        }
        let match1 = src.match(regex1);
        if (match1) {
            let [_, identifier] = match1;
            if (Object.prototype.hasOwnProperty.call(mosaics, identifier)) {
                mosaics[identifier].push(image);
            } else {
                mosaics[identifier] = [image];
            }
            continue;
        }
        let match2 = src.match(regex2);
        if (match2) {
            if (Object.prototype.hasOwnProperty.call(mosaics, "@rowcol")) {
                mosaics["@rowcol"].push(image);
            } else {
                mosaics["@rowcol"] = [image];
            }
            continue;
        }
    }
    for (let identifier in mosaics) {
        let images = mosaics[identifier];
        if (images.length < 4) {
            continue;
        }
        images[0].parentNode.classList.add("jvchat-mosaic-root");
        images[0].classList.add("jvchat-mosaic");
        for (let image of images.slice(1)) {
            image.parentNode.classList.add("jvchat-mosaic");
        }
    }
}

function improveImages(elem) {
    let imagesShack = elem.querySelectorAll(".img-shack, .message__urlImg");
    for (let image of imagesShack) {
        let src = image.src;
        let parent = image.parentNode;
        if (!src || !parent || !parent.href) {
            continue;
        }
        let extension = parent.href.split(".").pop();
        let direct = src.replace(/(.*?)\/minis\/(.*)\.\w+/i, "$1/fichiers/$2." + extension);
        image.setAttribute("data-src-mini", src);
        image.setAttribute("data-src-direct", direct);
        image.classList.add("jvchat-loadable-image");
        parent.href = direct;
        if (extension.toUpperCase() === "GIF") {
            image.src = direct;
            image.classList.remove("jvchat-loadable-image");
        } else if (configuration["load_images"]) {
            image.src = direct;
        }
        src = image.src;
        image.setAttribute("onerror", `this.onerror=null;this.src=this.getAttribute("data-src-direct");this.classList.remove("jvchat-loadable-image");`);
    }
}

function replacePostButton(clickEvent) {
    const oldElement = document.querySelector('.postMessage');
    const newElement = oldElement.cloneNode(true);
    oldElement.parentNode.replaceChild(newElement, oldElement);
    newElement.onclick = clickEvent;
    newElement.type = "button";
}

function getPanelHtml() {
    const panelHtml = `
<div id='jvchat-leftbar'>
    <div class='panel panel-jv-forum'>
        <div id="jvchat-leftbar-button">
            <div id="jvchat-leftbar-config">
                <span id="jvchat-leftbar-config-open" title="Afficher les paramètres"></span>
                <span id="jvchat-leftbar-config-close" class="jvchat-hide" title="Fermer les paramètres"></span>
            </div>
            <div id="jvchar-leftbar-size">
                <span id="jvchat-leftbar-reduce" title="Masquer la sidebar"></span>
                <span id="jvchat-leftbar-extend" class="jvchat-hide" title="Afficher la sidebar"></span>
            </div>
        </div>
        <div class='panel-body'>
            <div id='jvchat-info'>
                <div id='jvchat-profil' class='jvchat-hide'>
                    <h4 class='titre-info-fofo'>Profil</h4>
                    <h4 id='jvchat-user-pseudo'></h4>
                    <div id='jvchat-user-info'>
                        <a title="Ouvrir le profil" id="jvchat-user-avatar-link" target="_blank"><div id='jvchat-user-avatar' class='jvchat-rounded jvchat-user-avatar'></div></a>
                        <div id='jvchat-mp-and-notif'>
                            <a target="_blank" href="https://www.jeuxvideo.com/messages-prives/boite-reception.php" title="Ouvrir la boîte de réception" id="jvchat-user-mp-link"><span id="jvchat-user-mp" class="jv-account-number-mp" data-val="0"></span></a>
                            <a target="_blank" title="Ouvrir les notifications" href="https://www.jeuxvideo.com/messages-prives/boite-reception.php" id="jvchat-user-notif-link"><span id="jvchat-user-notif" class="jv-account-number-notif" data-val="0"></span></a>
                        </div>
                    </div>
                </div>
                <div id='jvchat-topic'>
                    <h4 class='titre-info-fofo'>Topic</h4>
                    <div id="jvchat-topic-info">
                        <div><strong><a title="Ouvrir le topic" id="jvchat-topic-title"></a></strong></div>
                        <span id="jvchat-topic-nb-connected"></span>
                        <span id="jvchat-topic-nb-messages"></span>
                    </div>
                </div>
                <div id='jvchat-refresh'>
                    <h4 class='titre-info-fofo'>Actualisation</h4>
                    <div id="jvchat-refresh-row">
                        <span id="jvchat-refresh-status"></span>
                        <button id="jvchat-refresh-button" type="button" title="Actualiser maintenant" aria-label="Actualiser maintenant">↻</button>
                    </div>
                    <label id="jvchat-turbo" title="Actualise la liste des messages plus rapidement">
                        <input id="jvchat-turbo-checkbox" type="checkbox">
                        <i></i>
                        <span id="jvchat-turbo-span">Mode Turbo</span>
                    </label>
                </div>
                <div id='jvchat-forum'>
                    <h4 class='titre-info-fofo'>Forum</h4>
                    <div id="jvchat-forum-info">
                        <div><strong><a title="Ouvrir le forum" id="jvchat-forum-title"></a></strong></div>
                    </div>
                </div>
                <div id='jvchat-sondage' class='jvchat-hide'>
                    <h4 class='titre-info-fofo'>Sondage</h4>
                    <div id="jvchat-sondage-bloc" class="bloc-sondage">
                        <label><span id="jvchat-sondage-intitule"></span></label>
                        <table class="tab-choix"><tbody id="jvchat-sondage-choix" class="notanswered"></tbody></table>
                        <span id="jvchat-sondage-votes"></span>
                    </div>
                </div>
                <div id='jvchat-quit-bloc'>
                    <button id="jvchat-quit" type="button" title="Revenir à l'affichage classique du topic">Quitter JVChat</button>
                </div>
            </div>
            <div id='jvchat-config' class='jvchat-hide'>
                <div id='jvchat-configuration'>
                    <h4 class='titre-info-fofo'>Configuration</h4>
                    <p id='jvchat-configuration-intro'><i>Les paramètres sont automatiquement sauvegardés et mis à jour lorsque vous les modifiez.</i></p>
                    <div class="jvchat-config-option" id="jvchat-play-sound">
                        <label>
                            <input id="jvchat-play-sound-checkbox" type="checkbox">
                            <span id="jvchat-play-sound-span">Alerte sonore</span>
                        </label>
                        <p>Joue un son de notification lorsqu'un nouveau message est posté et que vous êtes sur un onglet différent.</p>
                    </div>
                    <div class="jvchat-config-option" id="jvchat-mention-pill">
                        <label>
                            <input id="jvchat-mention-pill-checkbox" type="checkbox">
                            <span id="jvchat-mention-pill-span">Pastille des mentions</span>
                        </label>
                        <p>Affiche une pastille pour aller au message qui vous mentionne ou vous cite, s'il est arrivé sans que vous l'ayez vu.</p>
                    </div>
                    <div class="jvchat-config-option" id="jvchat-night-mode">
                        <label>
                            <input id="jvchat-night-mode-checkbox" type="checkbox">
                            <span id="jvchat-night-mode-span">Thème sombre</span>
                        </label>
                        <p>Bascule le thème clair / sombre de JVC, comme le bouton du bandeau du site : JVChat suit ce thème.</p>
                    </div>
                    <div class="jvchat-config-option" id="jvchat-auto-start">
                        <label>
                            <input id="jvchat-auto-start-checkbox" type="checkbox">
                            <span id="jvchat-auto-start-span">Activation automatique</span>
                        </label>
                        <p>Ouvre directement JVChat à l'ouverture d'un topic, sauf si le lien cible un message précis. Le bouton « Quitter JVChat » rétablit l'affichage classique.</p>
                    </div>
                    <div class="jvchat-config-option" id="jvchat-load-imagesc">
                        <label>
                            <input id="jvchat-load-images-checkbox" type="checkbox">
                            <span id="jvchat-load-images-span">Charger les images</span>
                        </label>
                        <p>Remplace les miniatures NoelShack avec l'image source complète afin de laisser apparaître la transparence (cela sollicite davantage votre connexion Internet).</p>
                    </div>
                    <div class="jvchat-config-option" id="jvchat-hide-mosaic">
                        <label>
                            <input id="jvchat-hide-mosaic-checkbox" type="checkbox">
                            <span id="jvchat-hide-mosaic-span">Masquer les mosaïques</span>
                        </label>
                        <p>Cache automatiquement les mosaïques d'images NoelShack pour réduire le flooding.</p>
                    </div>
                    <div class="jvchat-config-option jvchat-hide" id="jvchat-hide-risibank">
                        <label>
                            <input id="jvchat-hide-risibank-checkbox" type="checkbox">
                            <span id="jvchat-hide-risibank-span">Masquer le bloc RisiBank</span>
                        </label>
                        <p>Masque le panneau d'images ajouté par le userscript RisiBank pour gagner de la place verticale.</p>
                    </div>
                    <div class="jvchat-config-option jvchat-hide" id="jvchat-fast-requests">
                        <label>
                            <input id="jvchat-fast-requests-checkbox" type="checkbox">
                            <span id="jvchat-fast-requests-span">Requêtes rapides</span>
                        </label>
                        <p>Rétablit le rythme d'actualisation d'origine en faisant passer les requêtes par votre gestionnaire de scripts, afin d'éviter le blocage de JVC (erreur 429). Expérimental : surtout fiable avec Tampermonkey.</p>
                    </div>
                    <div class="jvchat-config-option" id="jvchat-turbo-delay">
                        <label>
                            <span>Délai Turbo</span>
                        </label>
                        <div class='jvchat-range-option'>
                            <input id="jvchat-turbo-delay-range" type="range" min="0" max="1000" step="50">
                            <span id="jvchat-turbo-delay-span">? ms</span>
                        </div>
                        <p>Ajuste le délai d'actualisation des messages en mode turbo (celui-ci permet une meilleure réactivité lors d'un quiz mais ne doit pas être activé continuellement).</p>
                    </div>
                    <div class="jvchat-config-option" id="jvchat-max-width">
                        <label>
                            <span>Largeur des messages</span>
                        </label>
                        <div class='jvchat-range-option'>
                            <input id="jvchat-max-width-range" type="range" min="0" max="100" step="1">
                            <span id="jvchat-max-width-span">? %</span>
                        </div>
                        <p>Configure l'espace utilisé horizontalement par les messages (une valeur réduite facilite la lecture sur les écrans larges).</p>
                    </div>
                </div>
            </div>
        </div>
    </div>
    <div id="jvchat-leftbar-resizer" title="Glisser pour ajuster la largeur de la barre latérale (double-clic : largeur par défaut)"></div>
</div>
`;
    return panelHtml;
}

function clearPage(document) {
    try {
        const jvchatCSS = GM_getResourceText('JVCHAT_CSS');
        if (jvchatCSS && typeof jvchatCSS === 'string' && jvchatCSS.length > 0) {
            GM_addStyle(jvchatCSS);
        } else {
            console.warn('[JVChat] @resource JVCHAT_CSS empty or unavailable.');
        }
    } catch (e) {
        console.warn('[JVChat] GM_getResourceText failed:', e);
    }

    // Assign id="bloc-formulaire-forum" to .container__post if new structure
    let formContainer = document.getElementById("bloc-formulaire-forum");
    if (!formContainer) {
        formContainer = document.querySelector(".container__post");
        if (formContainer) {
            formContainer.id = "bloc-formulaire-forum";
        }
    }

    if (formContainer) {
        let previsu = formContainer.querySelector(".messageEditor__containerPreview, .previsu-editor");
        if (previsu) {
            previsu.parentElement.removeChild(previsu);
        }
    }

    let messageTopic = getTextArea();
    if (messageTopic) {
        messageTopic.classList.add("jvchat-textarea");
        messageTopic.setAttribute("placeholder", "Hop hop hop, le message ne va pas s'écrire tout seul !");
        messageTopic.addEventListener("keydown", tryCatch(postMessageIfEnter));
        messageTopic.addEventListener("keydown", tryCatch(editLastMessageIfArrowUp));
        replacePostButton(tryCatch(postJvcMessage));
    }

    // New structure: #listMessages or .container__messages; old: .conteneur-messages-pagi
    let messagesContainer = document.getElementById("listMessages")
        || document.getElementsByClassName("conteneur-messages-pagi")[0];
    if (messagesContainer) {
        messagesContainer.insertAdjacentHTML("afterbegin", "<div id='jvchat-main'><div id='jvchat-history' class='jvchat-hide'><button id='jvchat-history-button' type='button'></button></div><hr class='jvchat-ruler'></div><button id='jvchat-new-messages' class='jvchat-hide' type='button'></button><button id='jvchat-mentions' class='jvchat-hide' type='button' title='Aller au message qui vous mentionne ou vous cite'></button>");
        messagesContainer.classList.add("jvchat-messages-container");
    }
    document.getElementById("forum-main-col").insertAdjacentHTML("afterbegin", "<div id='jvchat-alerts'><div id='jvchat-fixed-alert' class='jvchat-hide'><div class='alert-row'></div></div><div id='jvchat-turbo-warning' class='jvchat-hide'><button class='close jvchat-alert-hide' aria-hidden='true' data-dismiss='alert' type='button'>×</button><div class='alert-row'></div></div><div id='jvchat-degraded-refresh-warning' class='jvchat-hide'><div class='alert-row'></div></div></div>");
    document.getElementById("jvchat-alerts").insertAdjacentHTML("afterend", "<div id='jvchat-lock-notice' class='jvchat-hide'><i class='icon-lock'></i><div><strong>Topic verrouillé</strong><span id='jvchat-lock-reason'></span></div></div>");

    document.getElementsByClassName("layout__contentMain")[0].insertAdjacentHTML("afterbegin", getPanelHtml());
    document.getElementsByClassName("layout__contentMain")[0].insertAdjacentHTML("beforeend", "<div id='jvchat-right-padding'></div>");

    document.getElementById("page-messages-forum").classList.add("jvchat-root");

    // Hide the sticky toolbar (Répondre/Nouveau sujet/Liste/Actualiser)
    let stickyToolbar = document.getElementById("js-list-message-tools-actions");
    if (stickyToolbar) {
        stickyToolbar.classList.add("jvchat-hide");
    }

    // Hide the right sidebar (Sous forums / Infos / Favoris)
    let contentAside = document.querySelector(".layout__contentAside");
    if (contentAside) {
        contentAside.classList.add("jvchat-hide");
    }

    // Header de novembre 2026 : bandeau fixe (#header-main) et barre de liens des consoles (.layout__linkBar)
    let newHeaderBlocks = document.querySelectorAll("#header-main, .layout__linkBar");
    for (let block of newHeaderBlocks) {
        block.classList.add("jvchat-hide");
    }

    // Hide ads inside forum-main-col
    let adsInForum = document.querySelectorAll("#forum-main-col ins[data-ad-position], #forum-main-col .nosticky");
    for (let ad of adsInForum) {
        ad.classList.add("jvchat-hide");
    }

    if (formContainer) {
        formContainer.classList.add("jvchat-reduced");
        formContainer.classList.add("jvchat-hide");
    }

    document.getElementById("jvchat-main").addEventListener("click", tryCatch(dontScrollOnExpand));
    document.getElementById("jvchat-main").addEventListener("scroll", tryCatch(rememberScrollPosition));
    document.getElementById("jvchat-main").addEventListener("scroll", tryCatch(hideNewMessagesPillAtBottom));
    document.getElementById("jvchat-main").addEventListener("scroll", tryCatch(loadHistoryOnScrollUp));
    document.getElementById("jvchat-main").addEventListener("wheel", tryCatch(loadHistoryOnWheelUp), { passive: true });
    document.getElementById("jvchat-main").addEventListener("pointerover", tryCatch(animateSticker));
    document.getElementById("jvchat-main").addEventListener("mouseover", tryCatch(animateSticker));
    document.getElementById("jvchat-history-button").addEventListener("click", tryCatch(requestPreviousMessages));
    keepBottomOnResize();
    document.getElementById("jvchat-new-messages").addEventListener("click", tryCatch(showNewMessages));
    document.getElementById("jvchat-main").addEventListener("scroll", tryCatch(updateMentionsPill));
    document.getElementById("jvchat-mentions").addEventListener("click", tryCatch(showNextMention));

    document.getElementById("jvchat-alerts").addEventListener("click", tryCatch(closeAlert));

    document.getElementById("jvchat-leftbar-reduce").addEventListener("click", tryCatch(toggleSidebar));
    document.getElementById("jvchat-leftbar-extend").addEventListener("click", tryCatch(toggleSidebar));
    document.getElementById("jvchat-leftbar-config-open").addEventListener("click", tryCatch(toggleConfig));
    document.getElementById("jvchat-leftbar-config-close").addEventListener("click", tryCatch(toggleConfig));

    document.getElementById("jvchat-turbo-checkbox").addEventListener("change", tryCatch(toggleTurbo));
    document.getElementById("jvchat-refresh-button").addEventListener("click", tryCatch(manualRefresh));
    document.getElementById("jvchat-quit").addEventListener("click", tryCatch(quitJVChat));

    document.getElementById("jvchat-play-sound-checkbox").checked = configuration["play_sound"];
    document.getElementById("jvchat-play-sound-checkbox").addEventListener("change", tryCatch(togglePlaySoundOption));

    document.getElementById("jvchat-mention-pill-checkbox").checked = configuration["mention_pill"];
    document.getElementById("jvchat-mention-pill-checkbox").addEventListener("change", tryCatch(toggleMentionPillOption));

    document.getElementById("jvchat-night-mode-checkbox").addEventListener("change", tryCatch(toggleNightModeOption));
    watchJvcTheme();

    document.getElementById("jvchat-auto-start-checkbox").checked = configuration["auto_start"];
    document.getElementById("jvchat-auto-start-checkbox").addEventListener("change", tryCatch(toggleAutoStartOption));

    document.getElementById("jvchat-hide-mosaic-checkbox").checked = configuration["hide_mosaic"];
    document.getElementById("jvchat-hide-mosaic-checkbox").addEventListener("change", tryCatch(toggleHideMosaicOption));
    if (configuration["hide_mosaic"]) {
        document.getElementById("jvchat-main").classList.add("jvchat-hide-mosaics");
    }

    document.getElementById("jvchat-hide-risibank-checkbox").checked = configuration["hide_risibank"];
    document.getElementById("jvchat-hide-risibank-checkbox").addEventListener("change", tryCatch(toggleHideRisibankOption));
    if (configuration["hide_risibank"]) {
        document.body.classList.add("jvchat-hide-risibank");
    }

    // L'option n'a de sens que si le gestionnaire de scripts expose GM_xmlhttpRequest / GM.xmlHttpRequest
    if (getGmXhr() !== undefined) {
        document.getElementById("jvchat-fast-requests").classList.remove("jvchat-hide");
    }
    document.getElementById("jvchat-fast-requests-checkbox").checked = configuration["fast_requests"];
    document.getElementById("jvchat-fast-requests-checkbox").addEventListener("change", tryCatch(toggleFastRequestsOption));

    watchExternalBlocks();

    if (configuration["hide_alerts"]) {
        document.getElementById("jvchat-alerts").classList.add("jvchat-hide-alerts");
    }

    document.getElementById("jvchat-load-images-checkbox").checked = configuration["load_images"];
    document.getElementById("jvchat-load-images-checkbox").addEventListener("change", tryCatch(toggleLoadImagesOption));

    document.getElementById("jvchat-turbo-delay-range").value = configuration["turbo_delay"];
    document.getElementById("jvchat-turbo-delay-span").innerHTML = `${configuration["turbo_delay"]} ms`;
    document.getElementById("jvchat-turbo-delay-range").addEventListener("input", tryCatch(changeTurboDelayOption));

    document.getElementById("jvchat-max-width-range").value = configuration["max_width"];
    document.getElementById("jvchat-max-width-span").innerHTML = `${configuration["max_width"]} %`;
    document.getElementById("jvchat-max-width-range").addEventListener("input", tryCatch(changeMaxWidthOption));
    adjustMaxWidth(configuration["max_width"]);

    initSidebarResizer();
    applySidebarWidth(Number(configuration["sidebar_width"]) || 0);

    let favs = Array.from(document.querySelectorAll("link[rel='icon'], link[rel='shortcut icon']"));
    for (let fav of favs) {
        fav.parentElement.removeChild(fav);
    }
    setFavicon("");

    document.addEventListener("visibilitychange", function () {
        let hidden = document.hidden;
        if (hidden) {
            let newHr = document.getElementById("jvchat-ruler-new");
            if (newHr) {
                newHr.removeAttribute("id");
            }
            nbNewMessage = 0;
            mentionWhileHidden = false;
        } else {
            // La croix sur l'icône de l'onglet ne signale que les erreurs
            if (!isError) {
                setFavicon("");
            }
            resumeUpdatesWhenVisible();
            // Les mentions arrivées entre-temps et déjà à l'écran sont vues, les autres ont leur pastille
            updateMentionsPill();
        }
    });
}

function getSidebarWidthBounds() {
    // Mêmes bornes que dans la feuille de style : la zone des messages garde au moins 240 px
    let min = 150;
    return { min: min, max: Math.max(min, window.innerWidth - 240) };
}

function applySidebarWidth(width) {
    // 0 : largeur par défaut, qui s'adapte à la fenêtre
    let leftbar = document.getElementById("jvchat-leftbar");
    let isDown = isScrollDown();
    if (width > 0) {
        leftbar.style.setProperty("--jvchat-leftbar-width", `${width}px`);
    } else {
        leftbar.style.removeProperty("--jvchat-leftbar-width");
    }
    leftbar.classList.toggle("jvchat-leftbar-resized", width > 0);
    if (isDown) {
        setScrollDown();
    }
}

function initSidebarResizer() {
    let leftbar = document.getElementById("jvchat-leftbar");
    let resizer = document.getElementById("jvchat-leftbar-resizer");
    let drag = undefined;

    // Évènements "pointer" : un seul code pour la souris, le tactile et le stylet
    const onMove = tryCatch(function sidebarResizeMove(event) {
        if (!drag || event.pointerId !== drag.pointerId) {
            return;
        }
        let bounds = getSidebarWidthBounds();
        let width = Math.round(event.clientX - drag.grabOffset - leftbar.getBoundingClientRect().left);
        drag.width = Math.min(bounds.max, Math.max(bounds.min, width));
        applySidebarWidth(drag.width);
    });

    const onEnd = tryCatch(function sidebarResizeEnd(event) {
        if (!drag || event.pointerId !== drag.pointerId) {
            return;
        }
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onEnd);
        document.removeEventListener("pointercancel", onEnd);
        document.body.classList.remove("jvchat-resizing");
        // Un simple clic sans déplacement ne change rien
        if (drag.width !== undefined) {
            configuration["sidebar_width"] = drag.width;
            saveConfig();
        }
        drag = undefined;
    });

    resizer.addEventListener("pointerdown", tryCatch(function sidebarResizeStart(event) {
        if (drag || (event.pointerType === "mouse" && event.button !== 0)) {
            return;
        }
        event.preventDefault();
        // L'écart entre le pointeur et le bord de la barre est conservé pendant le glissement
        drag = { pointerId: event.pointerId, grabOffset: event.clientX - leftbar.getBoundingClientRect().right, width: undefined };
        try {
            // Sans capture, le glissement s'interromprait au survol d'un lecteur vidéo intégré (iframe)
            resizer.setPointerCapture(event.pointerId);
        } catch { /* capture indisponible : les écouteurs du document suffisent */ }
        document.body.classList.add("jvchat-resizing");
        document.addEventListener("pointermove", onMove);
        document.addEventListener("pointerup", onEnd);
        document.addEventListener("pointercancel", onEnd);
    }));

    resizer.addEventListener("dblclick", tryCatch(function sidebarResizeReset() {
        configuration["sidebar_width"] = 0;
        saveConfig();
        applySidebarWidth(0);
    }));
}

function toggleSidebar(event) {
    let isDown = isScrollDown();
    document.getElementById("jvchat-leftbar-extend").classList.toggle("jvchat-hide");
    document.getElementById("jvchat-leftbar-reduce").classList.toggle("jvchat-hide");
    document.getElementById("jvchat-leftbar-config").classList.toggle("jvchat-hide");
    document.getElementById("jvchat-leftbar").classList.toggle("jvchat-leftbar-reduced");
    if (isDown) {
        setScrollDown();
    }
}

function toggleConfig(event) {
    document.getElementById("jvchat-leftbar-config-open").classList.toggle("jvchat-hide");
    document.getElementById("jvchat-leftbar-config-close").classList.toggle("jvchat-hide");
    document.getElementById("jvchat-info").classList.toggle("jvchat-hide");
    document.getElementById("jvchat-config").classList.toggle("jvchat-hide");
}

function forceUpdate() {
    // If waiting for next update, restart it immediately, otherwise just wait for the HTTP request to end
    if (!fetchingMessages) {
        clearTimeout(currentTimeoutId);
        updateMessages(currentFetchedPage, true);
    }
}

function scheduleUpdate(delay, page, goToLast) {
    clearTimeout(currentTimeoutId);
    nextUpdateTimestamp = getTimestamp() + delay;
    currentTimeoutId = setTimeout(tryCatch(function scheduledUpdate() {
        updateMessages(page, goToLast);
    }), delay);
    updateRefreshStatus();
}

function canRefreshManually() {
    // Un délai minimal entre deux requêtes évite de déclencher soi-même une erreur 429
    let now = getTimestamp();
    return !fetchingMessages && !turboActivated && now >= rateLimitedUntil && now - lastUpdateTimestamp >= manualRefreshMinDelay;
}

function manualRefresh() {
    if (canRefreshManually()) {
        forceUpdate();
    }
}

function updateRefreshStatus() {
    let status = document.getElementById("jvchat-refresh-status");
    if (!status) {
        return;
    }
    let now = getTimestamp();
    let seconds = Math.ceil((nextUpdateTimestamp - now) / 1000);
    let text = "En cours…";
    if (now < rateLimitedUntil) {
        text = `En pause : reprise dans ${formatDelay(rateLimitedUntil - now)}`;
    } else if (!fetchingMessages && turboActivated) {
        text = "En continu";
    } else if (!fetchingMessages && seconds > 0) {
        text = `Prochaine dans ${seconds} s`;
    }
    if (status.textContent !== text) {
        status.textContent = text;
    }
    document.getElementById("jvchat-refresh-button").disabled = !canRefreshManually();
    updateHistoryLoader();
}

function updateNewMessagesPill() {
    let pill = document.getElementById("jvchat-new-messages");
    if (!pill) {
        return;
    }
    pill.textContent = unseenMessages > 1 ? `${unseenMessages} nouveaux messages ↓` : "1 nouveau message ↓";
    pill.classList.toggle("jvchat-hide", unseenMessages === 0);
}

function hideNewMessagesPillAtBottom() {
    if (unseenMessages > 0 && isScrollDown()) {
        unseenMessages = 0;
        updateNewMessagesPill();
    }
}

function showNewMessages() {
    setScrollDown();
    unseenMessages = 0;
    updateNewMessagesPill();
}

// ---- Mentions et citations ----
// Un message mentionne le compte connecté quand son auteur y écrit son pseudo, avec ou sans @, ou
// quand il cite directement l'un de ses messages. Le message est mis en évidence ; s'il arrive sans
// être vu (onglet en arrière-plan, fil remonté), une pastille permet d'y aller et l'icône de l'onglet
// change de couleur.

function normalizeQuoteDate(text) {
    return text.replace(/\s+/g, " ").trim().toLowerCase();
}

// Pseudo du compte en mot entier, précédé ou non d'un @ (les tirets et crochets font partie des pseudos)
function getMentionRegExp() {
    let pseudo = currentUser ? currentUser.author : undefined;
    if (!pseudo) {
        return undefined;
    }
    let escaped = pseudo.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
    return new RegExp(`(^|[^A-Za-z0-9_\\-\\[\\]])(@?${escaped})(?![A-Za-z0-9_\\-\\[\\]])`, "gi");
}

// Entoure chaque mention écrite par l'auteur du message. Le texte des citations n'est pas concerné :
// citer un message qui mentionnait le compte n'est pas le mentionner à nouveau.
function highlightMentions(content) {
    let regexp = getMentionRegExp();
    if (!regexp) {
        return false;
    }
    let ownerDocument = content.ownerDocument;
    let walker = ownerDocument.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    let textNodes = [];
    while (walker.nextNode()) {
        if (!walker.currentNode.parentElement.closest("blockquote, .jvchat-mention")) {
            textNodes.push(walker.currentNode);
        }
    }
    let found = false;
    for (let node of textNodes) {
        let text = node.textContent;
        let pieces = [];
        let last = 0;
        regexp.lastIndex = 0;
        for (let match = regexp.exec(text); match !== null; match = regexp.exec(text)) {
            let start = match.index + match[1].length;
            let mention = ownerDocument.createElement("span");
            mention.className = "jvchat-mention";
            mention.textContent = match[2];
            pieces.push(text.slice(last, start), mention);
            last = start + match[2].length;
        }
        if (pieces.length > 0) {
            pieces.push(text.slice(last));
            node.replaceWith(...pieces.filter(piece => piece !== ""));
            found = true;
        }
    }
    return found;
}

// En-tête d'une citation : « Le <date> à <heure> <pseudo> a écrit : » (JVChat, Déboucled...) ou
// « Le <date> à <heure> : » (bouton de JVC), jusqu'au premier retour à la ligne
function getQuoteHeader(blockquote) {
    let first = blockquote.firstElementChild;
    let container = first && first.tagName === "P" ? first : blockquote;
    let text = "";
    for (let node of container.childNodes) {
        if (node.nodeName === "BR" || node.nodeName === "BLOCKQUOTE") {
            break;
        }
        text += node.textContent;
    }
    let match = text.match(/^\s*Le\s+(.+?\sà\s+\d{1,2}:\d{2}:\d{2})\s*(?:(\S.*?)\s+a\s+écrit\s*)?:\s*$/i);
    return match ? { date: normalizeQuoteDate(match[1]), author: match[2] } : undefined;
}

// Seules les citations directes comptent, pas celles reprises à l'intérieur d'une autre citation
function isQuoteOfCurrentUser(content) {
    let pseudo = currentUser ? currentUser.author : undefined;
    if (!pseudo) {
        return false;
    }
    for (let blockquote of content.querySelectorAll("blockquote")) {
        if (blockquote.parentElement.closest("blockquote")) {
            continue;
        }
        let header = getQuoteHeader(blockquote);
        if (!header) {
            continue;
        }
        // Sans pseudo dans l'en-tête, la date désigne le message cité
        let own = header.author !== undefined ? header.author.toLowerCase() === pseudo.toLowerCase() : ownMessageDates.has(header.date);
        if (own) {
            return true;
        }
    }
    return false;
}

// Un message précédent du compte vient d'être chargé : les citations sans pseudo déjà affichées
// peuvent maintenant lui être rattachées
function refreshQuoteHighlights() {
    let pseudo = currentUser && currentUser.author ? currentUser.author.toLowerCase() : undefined;
    for (let message of document.querySelectorAll("#jvchat-main .jvchat-message:not(.jvchat-mentioned)")) {
        let author = message.querySelector(".jvchat-author");
        let content = message.querySelector(".jvchat-content");
        if (author && content && author.textContent.trim().toLowerCase() !== pseudo && isQuoteOfCurrentUser(content)) {
            message.classList.add("jvchat-mentioned");
        }
    }
}

// Message affiché dans le fil : ni supprimé, ni masqué par une extension (auteur ignoré de Déboucled)
function getShownMessage(id) {
    let message = document.querySelector(`#jvchat-main .jvchat-message[jvchat-id="${id}"]`);
    if (!message || message.style.display === "none" || message.classList.contains("jvchat-message-deleted")) {
        return null;
    }
    return message;
}

function isMessageInView(message) {
    let view = document.getElementById("jvchat-main").getBoundingClientRect();
    let box = message.getBoundingClientRect();
    let visible = Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top);
    // Au moins une ligne du message, ou le message entier s'il est plus petit
    return visible > 0 && visible >= Math.min(box.height, 24);
}

// Appelée une fois les extensions prévenues : elles ont pu masquer certains de ces messages
function notifyMentions(ids) {
    // Les messages du fil de départ sont mis en évidence, pas notifiés
    if (!threadInitialized) {
        return;
    }
    let shown = ids.filter(id => getShownMessage(id) !== null);
    if (shown.length === 0) {
        return;
    }
    unreadMentions.push(...shown);
    if (document.hidden) {
        mentionWhileHidden = true;
        setFavicon(nbNewMessage > 99 ? 99 : nbNewMessage);
    }
}

function updateMentionsPill() {
    let pill = document.getElementById("jvchat-mentions");
    if (!pill || (unreadMentions.length === 0 && pill.classList.contains("jvchat-hide"))) {
        return;
    }
    // Une mention est vue dès qu'elle passe à l'écran, onglet au premier plan
    unreadMentions = unreadMentions.filter(function isStillUnread(id) {
        let message = getShownMessage(id);
        return message !== null && (document.hidden || !isMessageInView(message));
    });
    let count = configuration["mention_pill"] ? unreadMentions.length : 0;
    if (count > 0) {
        let top = getShownMessage(unreadMentions[0]).getBoundingClientRect().top;
        let above = top < document.getElementById("jvchat-main").getBoundingClientRect().top;
        let text = `@ ${count} ${count > 1 ? "mentions" : "mention"} ${above ? "↑" : "↓"}`;
        if (pill.textContent !== text) {
            pill.textContent = text;
        }
    }
    pill.classList.toggle("jvchat-hide", count === 0);
}

function showNextMention() {
    let message = null;
    while (message === null && unreadMentions.length > 0) {
        message = getShownMessage(unreadMentions.shift());
    }
    if (message !== null) {
        let main = document.getElementById("jvchat-main");
        let view = main.getBoundingClientRect();
        let box = message.getBoundingClientRect();
        // Message centré dans le fil, ou calé en haut s'il est plus haut que la zone
        main.scrollTop += box.top - view.top - Math.max(0, (view.height - box.height) / 2);
        // Relance l'animation si le message vient déjà d'être signalé
        message.classList.remove("jvchat-mention-flash");
        void message.offsetWidth;
        message.classList.add("jvchat-mention-flash");
    }
    updateMentionsPill();
}

function updateHistoryLoader() {
    let loader = document.getElementById("jvchat-history");
    if (!loader) {
        return;
    }
    let hasMore = nextHistoryPage >= 1;
    let paused = getTimestamp() < rateLimitedUntil;
    let text = "Début du topic";
    if (hasMore && historyLoading) {
        text = "Chargement…";
    } else if (hasMore && paused) {
        text = "Messages précédents en pause";
    } else if (hasMore) {
        text = historyFailed ? "Réessayer le chargement" : "Messages précédents ↑";
    }
    let button = document.getElementById("jvchat-history-button");
    if (button.textContent !== text) {
        button.textContent = text;
    }
    button.disabled = !hasMore || historyLoading || paused;
    loader.classList.toggle("jvchat-history-start", !hasMore);
    loader.classList.toggle("jvchat-hide", nextHistoryPage === undefined);
}

function requestPreviousMessages() {
    let now = getTimestamp();
    if (historyLoading || !(nextHistoryPage >= 1) || now < rateLimitedUntil) {
        return;
    }
    historyLoading = true;
    historyFailed = false;
    updateHistoryLoader();
    // Comme pour le bouton « Actualiser », un délai minimal entre deux pages demandées évite de
    // déclencher une erreur 429 ; les requêtes rapides ne sont limitées qu'entre elles
    let last = lastHistoryTimestamp;
    if (!isFastTransportActive() && !turboActivated) {
        last = Math.max(last, lastUpdateTimestamp);
    }
    setTimeout(tryCatch(loadPreviousMessages), Math.max(0, last + historyMinDelay - now));
}

function loadPreviousMessages() {
    let page = nextHistoryPage;
    let timestamp = getTimestamp();

    function finish(failed) {
        historyLoading = false;
        historyFailed = failed;
        updateHistoryLoader();
    }

    if (!(page >= 1)) {
        finish(false);
        return;
    }

    function onSuccess(res) {
        // Le fil a été raccourci entre-temps : cette page ne précède plus le premier message affiché
        if (page !== nextHistoryPage) {
            finish(false);
            return;
        }
        if (getTopicError(res) !== undefined) {
            finish(true);
            return;
        }
        let added = addPreviousMessages(getMessages(res, getPayload(res)), timestamp);
        nextHistoryPage = page - 1;
        finish(false);
        if (added === 0) {
            // Page déjà affichée en entier : on passe à la précédente
            requestPreviousMessages();
        }
    }

    function onError(_, code, details) {
        if (code === 429) {
            setRateLimited(details && details.retryAfter);
        } else if (details && details.challenge) {
            setChallenged();
        }
        finish(true);
    }

    function onTimeout() {
        finish(true);
    }

    lastHistoryTimestamp = timestamp;
    urlToHistory.page = page;
    request("GET", buildURL(urlToHistory), onSuccess, onError, onTimeout, undefined, false, 20000);
}

function addPreviousMessages(messages, requestTimestamp) {
    let main = document.getElementById("jvchat-main");
    // Seuls les messages antérieurs au premier message affiché sont repris : la page peut être
    // déjà affichée en partie
    let previous = [];
    for (let message of messages) {
        if (main.querySelector(`.jvchat-message[jvchat-id="${message.id}"]`)) {
            break;
        }
        if (!message.blacklisted) {
            previous.push(message);
        }
    }
    if (previous.length === 0) {
        return 0;
    }

    let toInsert = "";
    let ownDates = ownMessageDates.size;
    for (let message of previous) {
        toInsert += makeMessage(message);
        lastEditionTime[message.id] = [requestTimestamp, message.edited, false];
    }
    firstMessageId = previous[0].id;
    firstMessageDate = previous[0].date;

    // Le fil reste sur le message qui était affiché : la hauteur ajoutée au-dessus est compensée
    let height = main.scrollHeight;
    let top = main.scrollTop;
    let firstBloc = main.getElementsByClassName("jvchat-bloc-message")[0];
    if (firstBloc) {
        firstBloc.insertAdjacentHTML("beforebegin", toInsert);
    } else {
        main.insertAdjacentHTML("beforeend", toInsert);
    }
    main.scrollTop = top + main.scrollHeight - height;

    for (let message of previous) {
        buildQuoteEvent(message.id);
        let event = new CustomEvent('jvchat:newmessage', { 'detail': { id: message.id, isEdit: false, isHistory: true } });
        dispatchEvent(event);
    }
    if (ownMessageDates.size > ownDates) {
        refreshQuoteHighlights();
    }
    return previous.length;
}

// Les messages les plus anciens viennent d'être retirés du fil : ils redeviennent des messages
// précédents, à recharger à partir de la page du premier message encore affiché
function resetHistoryStart(lastRemoved) {
    let first = document.querySelector("#jvchat-main .jvchat-message");
    if (!first) {
        return;
    }
    firstMessageId = parseInt(first.getAttribute("jvchat-id"));
    firstMessageDate = parseDate(first.querySelector(".jvchat-date").getAttribute("to-quote"));
    let page = parseInt(first.getAttribute("jvchat-page"));
    if (!isNaN(page)) {
        let pageCut = lastRemoved.getAttribute("jvchat-page") === first.getAttribute("jvchat-page");
        nextHistoryPage = pageCut ? page : page - 1;
    }
    historyFailed = false;
    updateHistoryLoader();
}

function loadHistoryOnScrollUp() {
    let top = document.getElementById("jvchat-main").scrollTop;
    let scrolledUp = top < lastMainScrollTop;
    lastMainScrollTop = top;
    // Seul un défilement vers le haut compte : dans un fil court, l'arrivée d'un message ne doit rien charger
    if (scrolledUp && top <= historyScrollThreshold) {
        requestPreviousMessages();
    }
}

function loadHistoryOnWheelUp(event) {
    // En haut du fil (ou si le fil ne défile pas), la molette ne produit plus d'évènement de défilement
    if (event.deltaY < 0 && document.getElementById("jvchat-main").scrollTop <= historyScrollThreshold) {
        requestPreviousMessages();
    }
}

// Comme sur le site, un sticker s'anime au survol : JVC en sert une version fixe (/p/st/) et une
// version animée (/p/)
function animateSticker(event) {
    let target = event.target;
    if (target && target.tagName === "IMG" && target.src.includes("/stickers/p/st/")) {
        target.src = target.src.replace("/stickers/p/st/", "/stickers/p/");
    }
}

// ---- Signalement ----
// JVChat reproduit la fenêtre de signalement du site, avec les mêmes classes (donc la même
// apparence) et le même protocole : l'URL de signalement du message décrit le formulaire en JSON,
// l'envoi se fait en POST sur cette URL avec la session du formulaire, et le captcha Turnstile
// n'est exécuté que si le serveur le demande.

// Signalement en cours : { root, content, messageId, url, locales, formType, formSession, ... }
let report = undefined;

function getMessagePermalink(id) {
    // L'ancre #post_ est conservée par la redirection du permalien : elle cible le message et
    // empêche l'activation automatique de JVChat
    return `https://www.jeuxvideo.com/forums/message/${id}#post_${id}`;
}

function makeElement(tag, className, text) {
    let element = document.createElement(tag);
    if (className) {
        element.className = className;
    }
    if (text !== undefined && text !== null) {
        element.textContent = text;
    }
    return element;
}

// Les messages d'erreur de JVC peuvent contenir du HTML : seul leur texte est affiché
function htmlToText(html) {
    let spaced = String(html).replace(/<br\s*\/?>/gi, " ");
    return new DOMParser().parseFromString(spaced, "text/html").body.textContent.replace(/\s+/g, " ").trim();
}

// Remplace chaque {clé} d'un modèle de texte fourni par JVC
function fillTemplate(template, values) {
    let text = String(template || "");
    for (let key of Object.keys(values)) {
        text = text.replace(`{${key}}`, values[key]);
    }
    return text;
}

async function requestReport(url, body) {
    let response = await fetch(url, {
        method: body ? "POST" : "GET",
        credentials: "include",
        headers: {
            "X-Requested-With": "XMLHttpRequest",
            "Accept": "application/json"
        },
        body: body
    });
    return await response.json();
}

// Une erreur inattendue ne doit pas laisser la fenêtre sans issue
function runReport(task) {
    task.catch(function reportCrashed(error) {
        console.error("[JVChat] Signalement :", error);
        if (report) {
            showReportFailure(["Une erreur est survenue dans JVChat pendant le signalement."]);
        }
    });
}

function openReport(messageId) {
    closeReport();
    let root = makeElement("div");
    root.id = "jvchat-report";
    root.innerHTML = `<div class="modalWrapper"><div class="modalWrapper__main" role="dialog" aria-modal="true" aria-labelledby="jvchat-report-title"><div class="modalWrapper__header"><div class="modalWrapper__title" id="jvchat-report-title">Faire un signalement</div><button class="modalWrapper__close" type="button" title="Fermer"><span class="icon-close"></span></button></div><div class="modalWrapper__content"></div></div></div><div class="modalWrapper__overflow"></div>`;
    document.body.appendChild(root);
    let wrapper = root.firstElementChild;
    report = {
        root: root,
        content: root.querySelector(".modalWrapper__content"),
        messageId: messageId,
        previousFocus: document.activeElement,
        locales: {},
        formSession: {},
        fields: {},
        sending: false,
        captchaRounds: 0
    };
    root.querySelector(".modalWrapper__close").addEventListener("click", tryCatch(closeReport));
    // Un clic à côté de la fenêtre la ferme, mais pas une sélection de texte relâchée en dehors
    let pressedOutside = false;
    wrapper.addEventListener("mousedown", function rememberReportPress(event) {
        pressedOutside = event.target === wrapper;
    });
    wrapper.addEventListener("click", tryCatch(function closeReportOnBackdrop(event) {
        if (event.target === wrapper && pressedOutside) {
            closeReport();
        }
    }));
    document.addEventListener("keydown", closeReportOnEscape);
    // Même apparition progressive que sur le site
    setTimeout(function showReport() {
        wrapper.classList.add("modalWrapper--isActive");
        root.lastElementChild.classList.add("modalWrapper__overflow--isActive");
    }, 25);
    runReport(loadReport(reportUrls[messageId]));
}

function closeReport() {
    if (!report) {
        return;
    }
    let closed = report;
    report = undefined;
    document.removeEventListener("keydown", closeReportOnEscape);
    let captcha = closed.root.querySelector(".jvchat-report-captcha-widget");
    if (captcha) {
        captcha.dispatchEvent(new CustomEvent("jvchat:captcha-remove", { bubbles: true }));
    }
    closed.root.remove();
    if (closed.previousFocus && document.contains(closed.previousFocus) && typeof closed.previousFocus.focus === "function") {
        closed.previousFocus.focus();
    }
}

let closeReportOnEscape = tryCatch(function reportKeydown(event) {
    if (event.key === "Escape") {
        closeReport();
    }
});

function setReportContent(...nodes) {
    report.content.textContent = "";
    report.content.append(...nodes);
}

function makeReportFallbackLink() {
    let link = makeElement("a", "jvchat-report-fallback", "Ouvrir le message sur le site pour le signaler");
    link.href = getMessagePermalink(report.messageId);
    link.target = "_blank";
    link.rel = "noopener";
    return link;
}

// Le signalement ne peut pas se poursuivre ici : le site reste accessible par le lien
function showReportFailure(messages) {
    let nodes = messages.map(message => makeElement("p", "report__error", message));
    let fallback = makeElement("p", "report__info");
    fallback.appendChild(makeReportFallbackLink());
    setReportContent(...nodes, fallback);
}

// Erreurs affichées dans le formulaire, qui reste ouvert
function showReportErrors(messages, withFallback) {
    let errors = report.content.querySelector(".jvchat-report-errors");
    errors.textContent = "";
    for (let message of messages) {
        errors.appendChild(makeElement("div", "", message));
    }
    if (withFallback) {
        errors.appendChild(makeReportFallbackLink());
    }
    errors.classList.toggle("jvchat-hide", messages.length === 0);
}

function getReportErrors(result) {
    let errors = result ? result.errors : undefined;
    if (!errors) {
        return [];
    }
    let list = typeof errors === "object" ? Object.values(errors) : [errors];
    return list.map(htmlToText).filter(text => text !== "");
}

function setReportSending(sending) {
    report.sending = sending;
    let submit = report.content.querySelector(".report__submit");
    submit.disabled = sending;
    submit.querySelector(".report__loader").classList.toggle("jvchat-hide", !sending);
}

async function loadReport(url) {
    let current = report;
    current.url = url;
    setReportContent(makeElement("p", "report__info", "Chargement…"));
    let data = undefined;
    try {
        data = await requestReport(url);
    } catch (error) {
        console.error("[JVChat] Signalement :", error);
    }
    // Fenêtre fermée entre-temps
    if (report !== current) {
        return;
    }
    renderReport(data);
}

function renderReport(data) {
    report.sending = false;
    if (!data || typeof data !== "object") {
        showReportFailure(["Le formulaire de signalement n'a pas pu être chargé."]);
        return;
    }
    let errors = getReportErrors(data);
    if (errors.length > 0) {
        showReportFailure(errors);
        return;
    }
    let renderers = { signalement: renderReportForm, boost: renderReportBoost, message: renderReportMessage, choice: renderReportChoice };
    if (!Object.prototype.hasOwnProperty.call(renderers, data.formType)) {
        showReportFailure(["Ce signalement n'est pas pris en charge par JVChat."]);
        return;
    }
    report.locales = data.locales || {};
    report.formType = data.formType;
    // Comme sur le site, la session du formulaire est renvoyée telle quelle avec le type de formulaire
    report.formSession = Object.assign({}, data.formSession, { formType: data.formType });
    report.fields = {};
    if (report.locales.title) {
        report.root.querySelector(".modalWrapper__title").textContent = report.locales.title;
    }
    renderers[data.formType](data);
}

function makeReportField(...children) {
    let field = makeElement("div", "report__field");
    field.append(...children);
    return field;
}

function makeReportSelect(name, placeholder) {
    let select = makeElement("select", "report__select");
    select.name = name;
    select.id = `jvchat-report-${name}`;
    let empty = makeElement("option", "", placeholder);
    empty.value = "";
    select.appendChild(empty);
    return select;
}

// Liste déroulante obligatoire, avec son message quand rien n'est choisi
function makeReportSelectWrapper(select, requiredMessage) {
    let wrapper = makeElement("div", "report__inputWrapper");
    let required = makeElement("div", "report__error jvchat-report-required jvchat-hide", requiredMessage);
    wrapper.append(select, required);
    select.addEventListener("change", tryCatch(function reportSelectChanged() {
        if (select.value !== "") {
            required.classList.add("jvchat-hide");
        }
    }));
    return wrapper;
}

// Valeur choisie, ou undefined (avec le message d'erreur) si rien ne l'est
function getReportSelectValue(select) {
    let missing = select.value === "";
    select.parentElement.querySelector(".jvchat-report-required").classList.toggle("jvchat-hide", !missing);
    if (missing) {
        select.focus();
        return undefined;
    }
    return select.value;
}

// Fin commune aux formulaires : emplacement du captcha (rempli seulement si le serveur le demande),
// erreurs renvoyées par le serveur, bouton d'envoi
function finishReportForm(form, submitLabel, onSubmit) {
    form.appendChild(makeElement("div", "report__captcha"));
    let errors = makeElement("div", "report__error jvchat-report-errors jvchat-hide");
    errors.setAttribute("role", "alert");
    form.appendChild(errors);
    let submit = makeElement("button", "simpleButton report__submit", submitLabel || "Valider");
    submit.type = "submit";
    submit.appendChild(makeElement("span", "loader report__loader jvchat-hide"));
    let actions = makeElement("div", "report__actions");
    actions.appendChild(submit);
    form.appendChild(actions);
    form.addEventListener("submit", tryCatch(function reportSubmitted(event) {
        event.preventDefault();
        onSubmit();
    }));
    setReportContent(form);
}

function makeReportFormElement() {
    let form = makeElement("form", "report");
    form.setAttribute("action", "#");
    form.noValidate = true;
    return form;
}

// Formulaire de signalement : pseudo, motif, remarques
function renderReportForm(data) {
    let locales = report.locales;
    let form = makeReportFormElement();
    form.appendChild(makeReportField(makeElement("label", "report__label", locales.pseudo), makeElement("span", "report__value", data.pseudo)));

    let select = makeReportSelect("motif", locales.motif_placeholder);
    let descriptions = {};
    let reasons = data.reasons || {};
    for (let group of Object.keys(reasons)) {
        let optgroup = makeElement("optgroup");
        optgroup.label = group;
        for (let reason of [].concat(reasons[group] || [])) {
            let option = makeElement("option", "", reason.label);
            option.value = reason.id;
            descriptions[reason.id] = reason.description || "";
            optgroup.appendChild(option);
        }
        select.appendChild(optgroup);
    }
    let motifLabel = makeElement("label", "report__label", locales.motif);
    motifLabel.htmlFor = select.id;
    let motifRequired = (locales.validation && locales.validation.motifRequired) || "Merci de sélectionner un motif.";
    form.appendChild(makeReportField(motifLabel, makeReportSelectWrapper(select, motifRequired)));

    // Explication du motif choisi, comme sur le site
    let description = makeElement("div", "report__description");
    let descriptionField = makeReportField(description);
    descriptionField.classList.add("jvchat-hide");
    form.appendChild(descriptionField);
    select.addEventListener("change", tryCatch(function reportMotifChanged() {
        description.textContent = descriptions[select.value] || "";
        descriptionField.classList.toggle("jvchat-hide", description.textContent === "");
    }));

    let textarea = makeElement("textarea", "report__textarea");
    textarea.name = "reason";
    textarea.id = "jvchat-report-reason";
    textarea.rows = 4;
    textarea.placeholder = locales.reason_placeholder || "";
    let reasonLabel = makeElement("label", "report__label", locales.reason);
    reasonLabel.htmlFor = textarea.id;
    let reasonWrapper = makeElement("div", "report__inputWrapper");
    reasonWrapper.appendChild(textarea);
    form.appendChild(makeReportField(reasonLabel, reasonWrapper));

    if (locales.info) {
        form.appendChild(makeReportField(makeElement("div", "report__description", locales.info)));
    }
    finishReportForm(form, locales.submit, function sendReport() {
        runReport(submitReport(false));
    });
    select.focus();
}

// Formulaire « boost » : confirmation simple, sans champ à remplir
function renderReportBoost(data) {
    let boost = data.boost || {};
    let form = makeReportFormElement();
    form.appendChild(makeElement("p", "report__info", boost.info));
    form.appendChild(makeReportField(makeElement("label", "report__label", boost.label), makeElement("span", "report__value", boost.value)));
    form.appendChild(makeReportField(makeElement("div", "report__description", boost.description)));
    if (boost.gta) {
        let gta = makeElement("p", "report__info", boost.gta.description);
        let link = makeElement("a", "", boost.gta.label);
        link.href = boost.gta.url;
        link.target = "_blank";
        link.rel = "noreferrer";
        gta.appendChild(link);
        form.appendChild(gta);
    }
    finishReportForm(form, boost.submit, function sendBoost() {
        runReport(submitReport(false));
    });
}

// Simple information (contenu déjà signalé ou déjà traité), avec l'historique du traitement s'il est fourni
function renderReportMessage(data) {
    let nodes = [makeElement("p", "report__info", data.message)];
    if (data.history !== undefined && data.history !== null) {
        nodes.push(makeReportHistory(data.history, report.locales.history || {}));
    }
    setReportContent(...nodes);
}

function makeReportHistory(history, locales) {
    let steps = Array.isArray(history) ? history : Object.values(history);
    let fragment = document.createDocumentFragment();
    if (steps.length === 0) {
        fragment.appendChild(makeElement("p", "", locales.empty));
        return fragment;
    }
    let title = makeElement("p");
    title.appendChild(makeElement("b", "", locales.title));
    fragment.appendChild(title);
    let list = makeElement("ul", "jvchat-report-history");
    for (let step of steps) {
        let item = makeElement("li", "", fillTemplate(locales.step_justification, { etape: step.etape }));
        let treatments = makeElement("ul");
        for (let treatment of step.traitements || []) {
            let pseudo = treatment.pseudo ? ` (${treatment.pseudo})` : "";
            let template = treatment.commentaire ? locales.traitement_with_justification : locales.traitement_without_justification;
            let line = makeElement("li");
            line.appendChild(makeElement("b", "", fillTemplate(template, { pseudo: pseudo, etat: treatment.etat })));
            if (treatment.commentaire) {
                line.append(makeElement("br"), treatment.commentaire);
            }
            if (treatment.motif) {
                line.append(makeElement("br"), fillTemplate(locales.motif_changed, { motif: treatment.motif }));
            }
            treatments.appendChild(line);
        }
        item.appendChild(treatments);
        if (step.decisions && step.decisions.length > 0) {
            item.append(fillTemplate(locales.step_decision, { etape: step.etape }));
            let decisions = makeElement("ul");
            for (let decision of step.decisions) {
                let line = makeElement("li");
                line.append(makeElement("b", "", fillTemplate(locales.decision, { type: decision.type })), makeElement("br"), decision.commentaire);
                decisions.appendChild(line);
            }
            item.appendChild(decisions);
        }
        list.appendChild(item);
    }
    fragment.appendChild(list);
    return fragment;
}

// Choix préalable : la réponse du site indique le formulaire à afficher ensuite
function renderReportChoice(data) {
    let locales = report.locales;
    let form = makeReportFormElement();
    let select = makeReportSelect("choice", locales.choice_placeholder);
    let fields = data.fields || {};
    for (let key of Object.keys(fields)) {
        let option = makeElement("option", "", fields[key] ? fields[key].name : "");
        option.value = key;
        select.appendChild(option);
    }
    let choiceRequired = (locales.validation && locales.validation.choiceRequired) || "Merci de faire un choix.";
    form.appendChild(makeReportField(makeReportSelectWrapper(select, choiceRequired)));
    finishReportForm(form, locales.submit, function sendChoice() {
        runReport(submitReportChoice(data.action));
    });
    select.focus();
}

async function submitReportChoice(action) {
    let current = report;
    if (!current || current.sending) {
        return;
    }
    let choice = getReportSelectValue(current.content.querySelector("select"));
    if (choice === undefined) {
        return;
    }
    let url = new URL(action, location.href);
    url.searchParams.set("choice", choice);
    setReportSending(true);
    let result = undefined;
    try {
        result = await requestReport(url.href);
    } catch (error) {
        console.error("[JVChat] Signalement :", error);
    }
    if (report !== current) {
        return;
    }
    if (!result || typeof result !== "object") {
        setReportSending(false);
        showReportErrors(["La connexion au serveur a échoué."]);
        return;
    }
    if (typeof result.url === "string" && result.url !== "") {
        // Le site referme sa fenêtre et attend un nouveau clic : JVChat enchaîne sur le formulaire indiqué
        reportUrls[current.messageId] = result.url;
        await loadReport(result.url);
    } else if (result.formType || result.errors) {
        renderReport(result);
    } else {
        finishReport(result, undefined);
    }
}

async function submitReport(afterCaptcha) {
    let current = report;
    if (!current || (current.sending && !afterCaptcha)) {
        return;
    }
    let form = current.content.querySelector("form");
    // Comme sur le site, les champs s'accumulent d'un envoi à l'autre : la session renvoyée par le
    // serveur ne reprend pas le type de formulaire, sans lequel il réaffiche le formulaire au lieu
    // de traiter l'envoi
    let fields = current.fields;
    if (current.formType === "boost") {
        fields.boost_submit = 1;
    } else {
        let motif = getReportSelectValue(form.elements["motif"]);
        if (motif === undefined) {
            return;
        }
        fields.motif = motif;
        // Les remarques ne sont envoyées que si elles sont renseignées
        if (form.elements["reason"].value !== "") {
            fields.reason = form.elements["reason"].value;
        } else {
            delete fields.reason;
        }
    }
    if (!afterCaptcha) {
        current.captchaRounds = 0;
    }
    // Un jeton ne sert qu'une fois
    if (current.captchaToken) {
        fields["cf-turnstile-response"] = current.captchaToken;
        current.captchaToken = undefined;
    } else {
        delete fields["cf-turnstile-response"];
    }
    Object.assign(fields, current.formSession);
    let body = new FormData();
    for (let key of Object.keys(fields)) {
        body.append(key, fields[key]);
    }

    setReportSending(true);
    showReportErrors([]);
    let result = undefined;
    try {
        result = await requestReport(current.url, body);
    } catch (error) {
        console.error("[JVChat] Signalement :", error);
    }
    if (report !== current) {
        return;
    }
    if (!result || typeof result !== "object") {
        setReportSending(false);
        showReportErrors(["La connexion au serveur a échoué."]);
        return;
    }
    if (result.formSession) {
        current.formSession = result.formSession;
    }
    if (result.needsCaptcha === true) {
        // Le serveur demande un captcha : il est exécuté, puis le formulaire est renvoyé avec le jeton
        if (current.captchaRounds >= 2) {
            setReportSending(false);
            showReportErrors(["La vérification anti-robot n'a pas abouti."], true);
            return;
        }
        current.captchaRounds++;
        executeReportCaptcha(current);
        return;
    }
    setReportSending(false);
    let errors = getReportErrors(result);
    if (errors.length > 0) {
        showReportErrors(errors);
        return;
    }
    // Le serveur confirme un signalement enregistré par un message de succès. Sans lui (formulaire
    // simplement réaffiché, réponse inattendue), rien ne dit que le signalement est passé
    let confirmed = Array.isArray(result.success) ? result.success.length > 0 : Boolean(result.success);
    if (current.formType === "signalement" && !confirmed) {
        showReportErrors(["JVC n'a pas confirmé le signalement : vous pouvez valider à nouveau."], true);
        return;
    }
    finishReport(result, current.locales.success);
}

function finishReport(result, message) {
    let messageId = report.messageId;
    closeReport();
    if (message) {
        // Confirmation passagère, comme la notification du site
        addAlertbox("success", htmlToText(message), 6000);
    }
    if (result && typeof result.url === "string" && result.url !== "") {
        reportUrls[messageId] = result.url;
    }
    if (result && result.refreshMessages) {
        setTimeout(tryCatch(forceUpdate), 1000);
    }
}

// Captcha Turnstile : affiché dans le formulaire au moment où le serveur le demande. Le jeton
// obtenu relance l'envoi.
function executeReportCaptcha(current) {
    let container = current.content.querySelector(".report__captcha");
    let widget = container.querySelector(".jvchat-report-captcha-widget");
    if (!widget) {
        let block = makeElement("div");
        let notice = makeElement("div", "jvchat-report-captcha-notice", "Protection par Turnstile - ");
        let privacy = makeElement("a", "", "Confidentialité");
        privacy.href = "https://www.cloudflare.com/fr-fr/privacypolicy/";
        let terms = makeElement("a", "", "Conditions");
        terms.href = "https://www.cloudflare.com/fr-fr/website-terms/";
        for (let link of [privacy, terms]) {
            link.target = "_blank";
            link.rel = "noopener";
            link.tabIndex = -1;
        }
        notice.append(privacy, " - ", terms);
        widget = makeElement("div", "jvchat-report-captcha-widget");
        widget.setAttribute("data-sitekey", turnstileSiteKey);
        block.append(notice, widget);
        container.appendChild(block);
        widget.addEventListener("jvchat:captcha-token", tryCatch(function reportCaptchaSolved() {
            if (report !== current) {
                return;
            }
            current.captchaToken = widget.getAttribute("data-jvchat-token");
            runReport(submitReport(true));
        }));
        widget.addEventListener("jvchat:captcha-error", tryCatch(function reportCaptchaFailed() {
            if (report !== current) {
                return;
            }
            setReportSending(false);
            showReportErrors([`La vérification anti-robot a échoué (${widget.getAttribute("data-jvchat-error") || "erreur inconnue"}).`], true);
        }));
    }
    installCaptchaBridge();
    widget.dispatchEvent(new CustomEvent("jvchat:captcha-execute", { bubbles: true }));
}

function installCaptchaBridge() {
    if (document.getElementById("jvchat-captcha-bridge")) {
        return;
    }
    let script = document.createElement("script");
    script.id = "jvchat-captcha-bridge";
    script.textContent = `(${captchaBridge.toString()})();`;
    document.head.appendChild(script);
}

// Exécutée dans le contexte de la page, où vit Turnstile, hors de portée du bac à sable du
// gestionnaire de scripts. Les échanges avec JVChat passent par des évènements et des attributs
// de l'élément qui reçoit le captcha.
function captchaBridge() {
    var widgets = new WeakMap();

    function notify(container, name, attribute, value) {
        container.setAttribute(attribute, value);
        container.dispatchEvent(new CustomEvent(name));
    }

    function whenReady(callback, onError) {
        if (window.turnstile) {
            callback();
            return;
        }
        if (!document.querySelector('script[src*="challenges.cloudflare.com/turnstile"]')) {
            // Même adresse que le site : son propre chargeur considère alors Turnstile comme chargé
            if (typeof window.onloadCallbackCaptcha !== "function") {
                window.onloadCallbackCaptcha = function () { };
            }
            var script = document.createElement("script");
            script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onloadCallbackCaptcha&render=explicit";
            script.onerror = function () {
                onError("chargement impossible");
            };
            document.head.appendChild(script);
        }
        var tries = 0;
        var timer = setInterval(function () {
            if (window.turnstile) {
                clearInterval(timer);
                callback();
            } else if (++tries > 100) {
                clearInterval(timer);
                onError("délai dépassé");
            }
        }, 100);
    }

    document.addEventListener("jvchat:captcha-execute", function (event) {
        var container = event.target;
        whenReady(function () {
            var id = widgets.get(container);
            if (id === undefined) {
                var theme = "auto";
                if (window.jvc && typeof window.jvc.hasDarkTheme === "function") {
                    theme = window.jvc.hasDarkTheme() ? "dark" : "light";
                }
                id = window.turnstile.render(container, {
                    sitekey: container.getAttribute("data-sitekey"),
                    theme: theme,
                    appearance: "interaction-only",
                    execution: "execute",
                    callback: function (token) {
                        notify(container, "jvchat:captcha-token", "data-jvchat-token", token);
                        window.turnstile.reset(id);
                    },
                    "error-callback": function (code) {
                        notify(container, "jvchat:captcha-error", "data-jvchat-error", String(code));
                        return true;
                    }
                });
                widgets.set(container, id);
            }
            window.turnstile.execute(id);
        }, function (reason) {
            notify(container, "jvchat:captcha-error", "data-jvchat-error", reason);
        });
    });

    document.addEventListener("jvchat:captcha-remove", function (event) {
        var id = widgets.get(event.target);
        if (id !== undefined && window.turnstile) {
            window.turnstile.remove(id);
            widgets.delete(event.target);
        }
    });
}

function getTopicKey() {
    try {
        return parseURL(document.URL).ids;
    } catch {
        return undefined;
    }
}

// Marqueurs propres à un topic, valables dans cet onglet : "Quitter JVChat" y suspend l'activation
// automatique jusqu'à une relance manuelle, et un rechargement demandé depuis JVChat (vérification
// Cloudflare) le relance une fois au retour.
function setTopicFlag(key, on) {
    try {
        let topicKey = getTopicKey();
        if (on && topicKey !== undefined) {
            sessionStorage.setItem(key, topicKey);
        } else if (!on) {
            sessionStorage.removeItem(key);
        }
    } catch { /* stockage de session indisponible */ }
}

function hasTopicFlag(key) {
    try {
        let stored = sessionStorage.getItem(key);
        return stored !== null && stored === getTopicKey();
    } catch {
        return false;
    }
}

function getClassicViewUrl() {
    // Même topic à la page suivie par le chat (la dernière), sans ancre
    let target = parseURL(document.URL);
    target.page = currentFetchedPage;
    target.anchor = "";
    return buildURL(target);
}

function quitJVChat() {
    // JVChat transforme trop la page pour la restaurer sur place : on recharge le topic en affichage classique
    leavingTopic = true;
    setTopicFlag(autoStartOffKey, true);
    let url = getClassicViewUrl();
    if (url === location.href) {
        location.reload();
    } else {
        location.assign(url);
    }
}

function reloadAndResume() {
    // La vérification Cloudflare ne se passe que par un chargement normal de la page : JVChat sera
    // relancé au retour sur le topic (voir shouldAutoStart)
    leavingTopic = true;
    setTopicFlag(resumeKey, true);
    location.reload();
}

// Cloudflare exige une vérification du navigateur (403 avec l'en-tête cf-mitigated: challenge).
// Aucune requête en arrière-plan ne peut la passer, pas même celles du site : il faut recharger la page.
function setChallenged() {
    if (!isError || !configuration["hide_alerts"]) {
        setFixedAlert("warning", "Cloudflare demande une vérification de votre navigateur (erreur 403), que JVChat ne peut pas passer à votre place. Rechargez la page pour la valider : JVChat se relancera ensuite.", true);
        let fixedAlert = document.getElementById("jvchat-fixed-alert");
        // Avec "Cacher les alertes", le message est une alerte refermable ajoutée juste après
        let alertBox = configuration["hide_alerts"] ? fixedAlert.nextElementSibling : fixedAlert;
        alertBox.getElementsByClassName("alert-row")[0].insertAdjacentHTML("beforeend", `<button type="button" class="jvchat-alert-reload">Recharger la page</button>`);
    }
    isError = true;
    isLocked = false;
    isAlert = false;
}

function getGmXhr() {
    if (typeof GM_xmlhttpRequest === "function") {
        return GM_xmlhttpRequest;
    }
    if (typeof GM !== "undefined" && GM && typeof GM.xmlHttpRequest === "function") {
        return function gmXhr(details) {
            // Certains gestionnaires renvoient une promesse rejetée en plus d'appeler onerror
            let pending = GM.xmlHttpRequest(details);
            if (pending && typeof pending.catch === "function") {
                pending.catch(function () { });
            }
        };
    }
    return undefined;
}

function isFastTransportActive() {
    return !!(configuration && configuration["fast_requests"]) && !fastTransportBroken && getGmXhr() !== undefined;
}

function getUpdateInterval() {
    let fast = isFastTransportActive();
    let interval = turboActivated ? configuration["turbo_delay"] : (fast ? fastUpdateIntervals : ecoUpdateIntervals)[updateIntervalIdx] * 1000;
    // Mode éco : un onglet en arrière-plan reste actualisé (compteur du favicon, alerte sonore) mais au ralenti
    if (!fast && document.hidden) {
        interval = Math.max(interval, hiddenUpdateInterval);
    }
    return interval;
}

function resumeUpdatesWhenVisible() {
    // Mode éco : l'actualisation était ralentie en arrière-plan, on reprend le rythme normal sans attendre
    if (fetchingMessages || isFastTransportActive()) {
        return;
    }
    let wait = lastUpdateTimestamp + getUpdateInterval() - getTimestamp();
    scheduleUpdate(Math.max(0, wait), currentFetchedPage, true);
}

function formatDelay(ms) {
    let seconds = Math.ceil(ms / 1000);
    if (seconds < 120) {
        return `${seconds} secondes`;
    }
    return `${Math.round(seconds / 60)} minutes`;
}

function parseRetryAfter(value) {
    if (!value) {
        return undefined;
    }
    let seconds = Number(value);
    if (!Number.isFinite(seconds)) {
        seconds = (Date.parse(value) - getTimestamp()) / 1000;
    }
    return seconds > 0 ? seconds : undefined;
}

// JVC (Cloudflare) a répondu 429 : on suspend l'actualisation au lieu d'insister, ce qui prolongerait le blocage
function setRateLimited(retryAfter) {
    rateLimitHits++;
    let cooldown = Math.min(rateLimitCooldown * Math.pow(2, rateLimitHits - 1), rateLimitMaxCooldown);
    if (retryAfter > 0) {
        cooldown = Math.max(cooldown, retryAfter * 1000);
    }
    rateLimitedUntil = getTimestamp() + cooldown;

    let message = `JVC limite temporairement les actualisations de JVChat (erreur 429). Reprise automatique dans ${formatDelay(cooldown)}.`;

    let turboCheckbox = document.getElementById("jvchat-turbo-checkbox");
    if (turboActivated && turboCheckbox) {
        turboCheckbox.checked = false;
        toggleTurbo();
        message += " Le mode turbo a été désactivé.";
    }

    if (!isError || !configuration["hide_alerts"]) {
        setFixedAlert("warning", message, true);
    }
    isError = true;
    isLocked = false;
    isAlert = false;
    return cooldown;
}

function scheduleTurboWarningDelay() {
    let now = getTimestamp();
    let maxAllowedTime = 60 * 1000;
    let lookupTime = now - 90 * 1000;
    let nbToCleanup = 0;
    let duration = 0;

    for (let session of turboDateSessions) {
        let begin = session[0];
        let end = session[1];
        if (end < lookupTime) {
            nbToCleanup++;
            continue;
        }
        duration += end - Math.max(lookupTime, begin);
    }

    for (let i = 0; i < nbToCleanup; i++) {
        turboDateSessions.shift();
    }

    let remainingTimeAllowed = Math.max(0, maxAllowedTime - duration);
    turboDateActivated = now;
    turboWarnTimeoutId = setTimeout(tryCatch(setTurboWarning), remainingTimeAllowed);
}

function toggleTurbo(event) {
    let checked = document.getElementById("jvchat-turbo-checkbox").checked;
    updateIntervalIdx = 2;
    if (!checked) {
        turboActivated = false;
        turboDateSessions.push([turboDateActivated, getTimestamp()]);
        clearTimeout(turboWarnTimeoutId);
        removeTurboWarning();
        turboDateActivated = undefined;
        turboWarnTimeoutId = -1;
    } else {
        turboActivated = true;

        if (!configuration["turbo_alerted"]) {
            configuration["turbo_alerted"] = true;
            saveConfig();
            alert(
                "Attention : le mode turbo va multiplier le nombre de requêtes effectuées pour récupérer les nouveaux messages.\n\n" +
                "Cependant, si trop de requêtes sont effectuées par minute, JVC bloque temporairement l'actualisation (erreur 429) et JVChat désactive alors le mode turbo.\n\n" +
                "N'activez le mode turbo que si vous participez à un quiz et qu'une question est sur le point d'être posée."
            );
        }

        scheduleTurboWarningDelay();
        forceUpdate();
    }
}

function togglePlaySoundOption(event) {
    let checked = document.getElementById("jvchat-play-sound-checkbox").checked;
    configuration["play_sound"] = checked;
    saveConfig();
}

function toggleMentionPillOption() {
    configuration["mention_pill"] = document.getElementById("jvchat-mention-pill-checkbox").checked;
    saveConfig();
    updateMentionsPill();
}

function isJvcDarkTheme() {
    // JVC pose theme-dark / theme-light sur <html> quand un thème a été choisi, sinon il suit celui du système
    let classes = document.documentElement.classList;
    if (classes.contains("theme-dark")) {
        return true;
    }
    if (classes.contains("theme-light")) {
        return false;
    }
    return typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function syncTheme() {
    // L'affichage suit déjà le thème via les variables CSS de JVC : seule la case reste à tenir à jour
    document.getElementById("jvchat-night-mode-checkbox").checked = isJvcDarkTheme();
}

function watchJvcTheme() {
    syncTheme();
    // Le thème peut aussi changer depuis un autre onglet ou avec celui du système
    let observer = new MutationObserver(tryCatch(syncTheme));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    if (typeof window.matchMedia === "function") {
        let media = window.matchMedia("(prefers-color-scheme: dark)");
        if (typeof media.addEventListener === "function") {
            media.addEventListener("change", tryCatch(syncTheme));
        }
    }
}

function toggleNightModeOption() {
    // JVChat suit le thème de JVC : la case actionne le bouton de thème du bandeau, masqué par JVChat
    let wanted = document.getElementById("jvchat-night-mode-checkbox").checked;
    let themeSwitch = document.querySelector(".js-header-theme-switch");
    if (themeSwitch) {
        themeSwitch.click();
    }
    if (isJvcDarkTheme() !== wanted) {
        let jvc = unsafeWindow.jvc;
        if (jvc && typeof jvc.toggleTheme === "function") {
            jvc.toggleTheme();
        }
    }
    syncTheme();
}

function toggleAutoStartOption() {
    let checked = document.getElementById("jvchat-auto-start-checkbox").checked;
    configuration["auto_start"] = checked;
    saveConfig();
}

function toggleHideMosaicOption(event) {
    let checked = document.getElementById("jvchat-hide-mosaic-checkbox").checked;
    configuration["hide_mosaic"] = checked;
    saveConfig();
    let isDown = isScrollDown();
    document.getElementById("jvchat-main").classList.toggle("jvchat-hide-mosaics");
    if (isDown) {
        setScrollDown();
    }
}

function toggleHideRisibankOption(event) {
    let checked = document.getElementById("jvchat-hide-risibank-checkbox").checked;
    setExternalBlockHidden("risibank", checked);
}

function toggleFastRequestsOption() {
    let checked = document.getElementById("jvchat-fast-requests-checkbox").checked;
    configuration["fast_requests"] = checked;
    saveConfig();
    // Nouvelle chance au transport GM s'il avait été écarté pendant cette session
    fastTransportBroken = false;
    updateIntervalIdx = 2;
    if (checked) {
        forceUpdate();
    }
}

const externalBlocks = {
    risibank: {
        configKey: "hide_risibank",
        blockId: "risibank-container",
        optionId: "jvchat-hide-risibank",
        checkboxId: "jvchat-hide-risibank-checkbox",
        bodyClass: "jvchat-hide-risibank",
        label: "RisiBank",
    },
};

function setExternalBlockHidden(key, hidden) {
    let def = externalBlocks[key];
    if (!def) return;
    configuration[def.configKey] = hidden;
    saveConfig();
    let isDown = isScrollDown();
    document.body.classList.toggle(def.bodyClass, hidden);
    let checkbox = document.getElementById(def.checkboxId);
    if (checkbox) {
        checkbox.checked = hidden;
    }
    let block = document.getElementById(def.blockId);
    if (block) {
        let btn = block.querySelector(":scope > .jvchat-external-toggle");
        if (btn) {
            btn.setAttribute("title", hidden ? `Afficher ${def.label}` : `Masquer ${def.label}`);
            btn.setAttribute("aria-pressed", hidden ? "true" : "false");
            btn.classList.toggle("jvchat-external-toggle--collapsed", hidden);
        }
    }
    if (isDown) {
        setScrollDown();
    }
}

function injectExternalBlockToggle(key) {
    let def = externalBlocks[key];
    let block = document.getElementById(def.blockId);
    if (!block) return;
    if (block.querySelector(":scope > .jvchat-external-toggle")) return;

    let hidden = !!configuration[def.configKey];
    let btn = document.createElement("button");
    btn.type = "button";
    btn.className = "jvchat-external-toggle" + (hidden ? " jvchat-external-toggle--collapsed" : "");
    btn.setAttribute("title", hidden ? `Afficher ${def.label}` : `Masquer ${def.label}`);
    btn.setAttribute("aria-pressed", hidden ? "true" : "false");
    btn.setAttribute("aria-label", `Masquer / Afficher ${def.label}`);

    let chevron = document.createElement("span");
    chevron.className = "jvchat-external-toggle__chevron";
    btn.appendChild(chevron);

    let title = document.createElement("span");
    title.className = "jvchat-external-toggle__title";
    title.textContent = def.label;
    btn.appendChild(title);

    btn.addEventListener("click", tryCatch(function (event) {
        event.preventDefault();
        event.stopPropagation();
        setExternalBlockHidden(key, !configuration[def.configKey]);
    }));

    block.insertBefore(btn, block.firstChild);
    block.classList.add("jvchat-external-block");
}

function watchExternalBlocks() {
    function check() {
        let allFound = true;
        for (let key in externalBlocks) {
            let def = externalBlocks[key];
            let block = document.getElementById(def.blockId);
            if (block) {
                let opt = document.getElementById(def.optionId);
                if (opt) {
                    opt.classList.remove("jvchat-hide");
                }
                injectExternalBlockToggle(key);
            } else {
                allFound = false;
            }
        }
        return allFound;
    }

    check();
    let observer = new MutationObserver(function () {
        check();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    // Stop observing after a while to avoid permanent overhead.
    setTimeout(function () { observer.disconnect(); }, 30000);
}

function toggleLoadImagesOption(event) {
    let checked = document.getElementById("jvchat-load-images-checkbox").checked;
    configuration["load_images"] = checked;
    saveConfig();
    for (let image of document.getElementsByClassName("jvchat-loadable-image")) {
        image.src = image.getAttribute(checked ? "data-src-direct" : "data-src-mini");
    }
}

function changeTurboDelayOption(event) {
    let ms = document.getElementById("jvchat-turbo-delay-range").value;
    document.getElementById("jvchat-turbo-delay-span").innerHTML = `${ms} ms`;
    configuration["turbo_delay"] = parseInt(ms);
    saveConfig();
}

function changeMaxWidthOption(event) {
    let maxWidth = parseInt(document.getElementById("jvchat-max-width-range").value);
    document.getElementById("jvchat-max-width-span").innerHTML = `${maxWidth} %`;
    configuration["max_width"] = maxWidth;
    saveConfig();
    adjustMaxWidth(maxWidth);
}

function adjustMaxWidth(maxWidth) {
    document.getElementById("forum-main-col").style["flex-grow"] = maxWidth;
    document.getElementById("jvchat-right-padding").style["flex-grow"] = 100 - maxWidth;
}

function closeAlert(event) {
    let target = event.target;
    if (!target) {
        return;
    }
    if (target.classList.contains("jvchat-alert-close")) {
        let parent = target.parentElement;
        parent.parentElement.removeChild(parent);
    } else if (target.classList.contains("jvchat-alert-hide")) {
        let parent = target.parentElement;
        parent.classList.add("jvchat-hide");
    } else if (target.classList.contains("jvchat-alert-reload")) {
        reloadAndResume();
    }
}


function getMessageIdFromUrl(messageUrl) {
    const urlObj = new URL(messageUrl);
    if (!urlObj?.hash?.length) return;
    const match = urlObj.hash.match(/^#post_(?<messageid>[0-9]{10})/);
    return match?.groups?.messageid;
}

function getTopicId() {
    const blocFormulaireElem = document.querySelector('#bloc-formulaire-forum');
    if (blocFormulaireElem) {
        let topicId = blocFormulaireElem.getAttribute('data-topic-id');
        if (topicId) return topicId;
    }
    // Fallback: extract from payload
    try {
        let payload = getForumPayload();
        if (payload && payload.topicId) return String(payload.topicId);
    } catch { /* ignore */ }
    // Fallback: extract from URL
    const urlRegex = /\/forums\/\d+-\d+-(\d+)-/;
    const match = window.location.pathname.match(urlRegex);
    if (match) return match[1];
    return undefined;
}

function getForumId() {
    const forumRegex = /^\/forums\/(?:0|1|42)-(?<forumid>[0-9]+)-[0-9]+-[0-9]+-0-[0-9]+-0-.*\.htm$/i;
    const currentUrl = window.location.pathname;
    const matches = forumRegex.exec(currentUrl);
    if (!matches) return null;
    const forumId = parseInt(matches.groups.forumid.trim());
    return forumId;
}

function decodeForumPayloadString(raw) {
    if (!raw) return undefined;
    // Depuis le 11 juin 2026, jvc.forumsAppPayload est en base64(gzip(JSON)).
    // Info : www.jeuxvideo.com/forums/message/1300105844
    // On utilise fflate (gunzipSync) car DecompressionStream natif est asynchrone,
    // incompatible avec l'usage synchrone du payload dans le reste du script.
    try {
        const bytes = Uint8Array.from(atob(raw), c => c.charCodeAt(0));
        const json = fflate.strFromU8(fflate.gunzipSync(bytes));
        return JSON.parse(json);
    } catch {
        // Fallback ancien format : base64(JSON)
        try {
            return JSON.parse(atob(raw));
        } catch {
            return undefined;
        }
    }
}

function getForumPayload() {
    return decodeForumPayloadString(unsafeWindow.jvc.forumsAppPayload);
}

// Retourne le payload courant sans jamais lever d'exception (freshPayload en
// priorité, sinon extraction depuis la variable globale jvc.forumsAppPayload).
function getActivePayload() {
    if (freshPayload) return freshPayload;
    try {
        return getForumPayload();
    } catch {
        return undefined;
    }
}

function getTextArea() {
    return document.getElementById("message_reponse") || document.getElementById("message_topic");
}

function setTextAreaValue(textarea, value) {
    const prototype = Object.getPrototypeOf(textarea);
    const nativeSetter = Object.getOwnPropertyDescriptor(prototype, 'value').set;
    nativeSetter.call(textarea, value);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

function displayError(message) {
    console.error("JVChat error : ", message);
    if (typeof addAlertbox === 'function') {
        addAlertbox("danger", message);
    } else {
        alert(`JVChat error : ${message}`);
    }
}

function handleApiResponseError(response, operation = "[N/A]") {
    let errorMessage = null;
    if (response && Array.isArray(response.erreur) && response.erreur.length > 0) {
        errorMessage = response.erreur.join(', ');
    } else if (response && response.errors && (Array.isArray(response.errors) ? response.errors.length > 0 : Object.keys(response.errors).length > 0)) {
        errorMessage = Array.isArray(response.errors) ? response.errors.join(', ') : Object.values(response.errors).join(', ');
    }

    if (errorMessage) {
        displayError(`Erreur lors de ${operation} : ${errorMessage}`);
        return true;
    }
    return false;
}


async function postJvcMessage() {
    const payload = getActivePayload();
    // Approche payload (primaire) : tout est reconstruit depuis le payload JVC,
    // sans dépendre du <form> DOM que JVC retire progressivement.
    const canUsePayload = !!(payload && payload.formSession && payload.ajaxToken
        && payload.topicId !== undefined && payload.forumId !== undefined);

    if (!canUsePayload && !freshForm) {
        addAlertbox("danger", "Impossible de poster le message, aucun payload ni formulaire trouvé");
        return;
    }

    let textarea = getTextArea();
    let formulaire = document.getElementById("bloc-formulaire-forum");
    // Désactivée pendant l'envoi, la zone de saisie perd le focus : il lui est rendu ensuite, pour
    // qu'elle reste ouverte quand on enchaîne les messages au clavier
    let hadFocus = document.activeElement === textarea;

    formulaire.classList.add("jvchat-disabled-form");
    textarea.setAttribute("disabled", "true");

    let formData;

    if (canUsePayload) {
        // ----- Approche payload (primaire) -----
        formData = new FormData();
        formData.set("text", textarea.value);
        formData.set("topicId", payload.topicId);
        formData.set("forumId", payload.forumId);
        let aliasRang = document.getElementById('form_alias_rang');
        formData.set("group", aliasRang?.value || "1");
        formData.set("messageId", "undefined");
        const formSession = payload.formSession;
        for (const key in formSession) {
            if (Object.hasOwnProperty.call(formSession, key)) {
                formData.append(key, formSession[key]);
            }
        }
        formData.set("ajax_hash", payload.ajaxToken);
    } else {
        // ----- Fallback : construction depuis le <form> DOM (ancienne approche) -----
        formData = new FormData(freshForm);
        formData.set("text", textarea.value);
        formData.set("topicId", getTopicId());
        formData.set("forumId", getForumId());
        formData.set("group", "1");
        formData.set("messageId", "undefined");

        const forumPayload = payload || getActivePayload();
        const formSessionData = forumPayload && forumPayload.formSession;
        for (const key in formSessionData) {
            if (Object.hasOwnProperty.call(formSessionData, key)) {
                formData.append(key, formSessionData[key]);
            }
        }

        let fs_custom_input = Array.from(freshForm.elements).find(e => /^fs_[a-f0-9]{40}$/i.test(e.name));
        if (fs_custom_input && !formData.has(fs_custom_input.name)) {
            formData.set(fs_custom_input.name, fs_custom_input.value);
        }
        if (!formData.has("ajax_hash")) {
            let ajax_hash = freshForm.querySelector('input[name="ajax_hash"]')?.value || freshHash;
            formData.set("ajax_hash", ajax_hash);
        }
    }

    const boundary = "----geckoformboundary" + Math.random().toString(16).slice(2);
    let body = "";
    for (let [key, value] of formData.entries()) {
        body += `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`;
    }
    body += `--${boundary}--\r\n`;

    let timeout = turboActivated ? 5000 : 20000;
    postingMessage = true;

    try {
        const response = await Promise.race([
            fetch("https://www.jeuxvideo.com/forums/message/add", {
                method: "POST",
                credentials: "include",
                headers: {
                    "Accept": "application/json",
                    "Accept-Language": "fr",
                    "x-requested-with": "XMLHttpRequest",
                    "Content-Type": `multipart/form-data; boundary=${boundary}`,
                    "Pragma": "no-cache",
                    "Cache-Control": "no-cache"
                },
                referrer: document.URL,
                body: body,
                mode: "cors"
            }),
            new Promise((_, reject) => setTimeout(() => reject(new Error("Timeout")), timeout))
        ]);

        if (!response.ok) {
            throw new Error(`Erreur HTTP ${response.status}`);
        }

        const res = await response.json();

        formulaire.classList.remove("jvchat-disabled-form");
        textarea.removeAttribute("disabled");
        if (hadFocus) {
            textarea.focus();
        }

        if (handleApiResponseError(res, 'l\'envoi du message')) {
            // Renouvellement du CRPS (form-session) si JVC en renvoie un nouveau
            if (res && res.formSession && freshPayload) {
                freshPayload.formSession = res.formSession;
            }
            return;
        }

        let messageId = res?.messageId || res?.id || null;
        if (!messageId && response.url) {
            messageId = getMessageIdFromUrl(response.url);
        }
        if (messageId) {
            const detail = { 'detail': { id: messageId, content: textarea.value, username: currentUser.author } };
            const event = new CustomEvent('jvchat:postmessage', detail);
            dispatchEvent(event);
        }

        setTimeout(tryCatch(forceUpdate), 1000);

        setTextAreaValue(textarea, '');

        setTextareaHeight();
        setScrollDown();
        postingMessage = false;

    } catch (err) {
        addAlertbox("danger", err.message || err);
        formulaire.classList.remove("jvchat-disabled-form");
        textarea.removeAttribute("disabled");
        if (hadFocus) {
            textarea.focus();
        }
        postingMessage = false;
    }
}

function finishEdition() {
    // Édition lancée au clavier depuis la zone de saisie : on y rend le focus
    if (editReturnFocus) {
        editReturnFocus = false;
        let textarea = getTextArea();
        if (textarea) {
            textarea.focus();
        }
    }
}

async function requestMessageDataForEdit(messageId, messageBloc, fromKeyboard) {
    editReturnFocus = fromKeyboard === true;
    const ajaxHash = getJvcHash("liste_messages");
    if (!ajaxHash) {
        displayError("Hash AJAX (liste_messages) introuvable pour l'édition.");
        return;
    }

    // New JVC endpoint (2026): GET form values as JSON
    const url = `https://www.jeuxvideo.com/forums/message/edit/form-values?id_message=${messageId}&ajax_hash=${ajaxHash}`;
    const originalContentDiv = messageBloc.querySelector(".jvchat-content");

    originalContentDiv.classList.add("jvchat-hide");

    try {
        const response = await fetch(url, {
            method: 'GET',
            credentials: 'include',
            headers: {
                'X-Requested-With': 'XMLHttpRequest',
                'Accept': 'application/json'
            }
        });
        const data = await response.json();

        if (handleApiResponseError(data, "récupération des données d'édition")) {
            originalContentDiv.classList.remove("jvchat-hide");
            return;
        }

        if (!messageBloc.originalHTML) {
            messageBloc.originalHTML = originalContentDiv.innerHTML;
        }

        // Récupère le JVCode (corps du message) et la form-session (jetons
        // anti-CSRF / CRPS) à renvoyer telle quelle dans le POST d'édition.
        // JVC renvoie généralement un objet `formSession`, mais on couvre aussi
        // les variantes (clés `fs_*` à la racine, ou `edit_form_session`).
        const jvcode = data.jvcode || data.text || data.message || "";
        const formSession = {};
        if (data.formSession && typeof data.formSession === "object") {
            Object.assign(formSession, data.formSession);
        }
        for (const key in data) {
            if (key.startsWith("fs_")) {
                formSession[key] = data[key];
            }
        }
        if (data.edit_form_session && typeof data.edit_form_session === "object") {
            Object.assign(formSession, data.edit_form_session);
        }

        renderEditInterface(messageBloc, messageId, jvcode, formSession, ajaxHash);

    } catch (error) {
        displayError(`Fetch error : ${error.message}`);
        originalContentDiv.classList.remove("jvchat-hide");
    }
}

function renderEditInterface(messageBloc, messageId, jvcode, formSession, ajaxHashPourPost) {
    const originalContentDiv = messageBloc.querySelector(".jvchat-content");
    const editionDiv = messageBloc.querySelector(".jvchat-edition");

    editionDiv.innerHTML = '';

    const textarea = document.createElement("textarea");
    textarea.className = "jvchat-edition-textarea";
    textarea.value = jvcode;

    const buttonsDiv = document.createElement("div");
    buttonsDiv.className = "jvchat-edition-buttons";

    const submitButton = document.createElement("button");
    submitButton.type = "button";
    submitButton.textContent = "Valider";
    submitButton.className = "jvchat-edition-submit";
    submitButton.onclick = () => submitEditedMessage(messageBloc, messageId, textarea.value, formSession, ajaxHashPourPost);

    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.textContent = "Annuler";
    cancelButton.className = "jvchat-edition-cancel-btn";
    cancelButton.onclick = () => {
        editionDiv.classList.add("jvchat-hide");
        editionDiv.innerHTML = '';
        originalContentDiv.classList.remove("jvchat-hide");
        if (messageBloc.originalHTML) {
            originalContentDiv.innerHTML = messageBloc.originalHTML;
        }
        finishEdition();
    };

    // Clavier : Entrée valide, Maj+Entrée insère un saut de ligne, Échap annule
    textarea.addEventListener("keydown", tryCatch(function editionKeydown(event) {
        let isSubmit = event.key === "Enter" && !event.shiftKey && !event.isComposing;
        if (!isSubmit && event.key !== "Escape") {
            return;
        }
        event.preventDefault();
        // Envoi en cours : le formulaire est verrouillé, comme pour la souris
        if (editionDiv.classList.contains("jvchat-disabled-form")) {
            return;
        }
        (isSubmit ? submitButton : cancelButton).click();
    }));

    const hint = document.createElement("small");
    hint.className = "jvchat-edition-hint";
    hint.textContent = "Entrée : valider · Maj+Entrée : nouvelle ligne · Échap : annuler";

    buttonsDiv.appendChild(submitButton);
    buttonsDiv.appendChild(cancelButton);
    buttonsDiv.appendChild(hint);

    editionDiv.appendChild(textarea);
    editionDiv.appendChild(buttonsDiv);

    originalContentDiv.classList.add("jvchat-hide");
    editionDiv.classList.remove("jvchat-hide");
    textarea.focus();
}

async function submitEditedMessage(messageBloc, messageId, newText, formSession, ajaxHash) {
    const payload = getActivePayload();
    // Approche payload (primaire) : topicId / forumId / ajax_hash issus du payload.
    // Fallback (ancienne approche) : helpers DOM + hash liste_messages reçu en paramètre.
    const canUsePayload = !!(payload && payload.ajaxToken
        && payload.topicId !== undefined && payload.forumId !== undefined);

    const topicId = canUsePayload ? payload.topicId : getTopicId();
    const forumId = canUsePayload ? payload.forumId : getForumId();
    const ajaxHashToUse = canUsePayload ? payload.ajaxToken : ajaxHash;
    const aliasRang = document.getElementById('form_alias_rang');
    const group = aliasRang?.value || "1";

    const originalContentDiv = messageBloc.querySelector(".jvchat-content");
    const editionDiv = messageBloc.querySelector(".jvchat-edition");

    const formData = new FormData();
    formData.append("text", newText);
    formData.append("messageId", messageId);
    formData.append("topicId", topicId);
    formData.append("forumId", forumId);
    formData.append("group", group);

    // Append every fs_* form-session token returned by the GET form-values call
    for (const key in formSession) {
        if (Object.hasOwnProperty.call(formSession, key)) {
            formData.append(key, formSession[key]);
        }
    }
    formData.append("ajax_hash", ajaxHashToUse);
    formData.append("resetFormAfterSuccess", "false");

    editionDiv.classList.add("jvchat-disabled-form");

    try {
        const response = await fetch("https://www.jeuxvideo.com/forums/message/edit", {
            method: 'POST',
            credentials: 'include',
            headers: {
                'X-Requested-With': 'XMLHttpRequest',
                'Accept': 'application/json'
            },
            body: formData
        });
        const data = await response.json();

        editionDiv.classList.remove("jvchat-disabled-form");

        if (handleApiResponseError(data, "enregistrement de l'édition")) {
            // Renouvellement du CRPS (form-session) si JVC en renvoie un nouveau
            if (data && data.formSession && freshPayload) {
                freshPayload.formSession = data.formSession;
            }
            return;
        }

        if (data.html) {
            originalContentDiv.innerHTML = data.html;
            fixMessage(originalContentDiv);
            detectMosaic(originalContentDiv);
            improveImages(originalContentDiv);
        }

        editionDiv.classList.add("jvchat-hide");
        editionDiv.innerHTML = '';
        originalContentDiv.classList.remove("jvchat-hide");
        finishEdition();

        if (lastEditionTime && lastEditionTime[messageId]) {
            lastEditionTime[messageId][0] = getTimestamp();
            lastEditionTime[messageId][1] = "édité";
        } else if (lastEditionTime) {
            lastEditionTime[messageId] = [getTimestamp(), "édité", false];
        }

        const eventDetail = { 'detail': { id: messageId, isEdit: true, newHtml: data.html } };
        const customEvent = new CustomEvent('jvchat:newmessage', eventDetail);
        dispatchEvent(customEvent);

        if (typeof forceUpdate === 'function') {
            setTimeout(forceUpdate, 250);
        }
    } catch (error) {
        displayError(`Fetch error : ${error.message}`);
        editionDiv.classList.remove("jvchat-disabled-form");
    }
}

function requestDelete(bloc) {
    let contentClasses = bloc.getElementsByClassName("jvchat-content")[0].classList;
    contentClasses.add("disabled-content");

    let id = parseInt(bloc.getAttribute("jvchat-id"));

    function onSuccess(res) {
        contentClasses.remove("disabled-content");
        // Legacy response: { erreur: [...] } / New response: { success: true } or { errors: [...] }
        const errors = (res && (res.erreur || res.errors)) || [];
        if (Array.isArray(errors) && errors.length > 0) {
            for (let err of errors) {
                addAlertbox("danger", typeof err === "string" ? err : (err.message || JSON.stringify(err)));
            }
            return;
        }

        let [timestamp, edition, deleted] = lastEditionTime[id];

        if (deleted === true) {
            return;
        }

        let isDown = isScrollDown();

        if (!bloc.getElementsByClassName("jvchat-edition")[0].classList.contains("jvchat-hide")) {
            bloc.getElementsByClassName("jvchat-content")[0].classList.remove("jvchat-hide");
            bloc.getElementsByClassName("jvchat-edition")[0].classList.add("jvchat-hide");
        }

        bloc.closest(".jvchat-message").classList.add("jvchat-message-deleted");
        lastEditionTime[id] = [timestamp, edition, true];

        if (isDown) {
            setScrollDown();
        }
    }

    function onError(err, _) {
        addAlertbox("danger", err);
        contentClasses.remove("disabled-content");
    }

    function onTimeout(err) {
        addAlertbox("warning", err);
        contentClasses.remove("disabled-content");
    }


    // New JVC endpoint (2026): POST with query params, no body.
    let url = `https://www.jeuxvideo.com/forums/message/delete?ids=${id}&type=delete&ajax_hash=${encodeURIComponent(freshDeletionHash)}`;
    request("POST", url, onSuccess, onError, onTimeout, null, true, 5000, false);
}

function countLines(text) {
    return text.split(/\r|\r\n|\n/).length;
}

function computeHeight(lines) {
    return 1 * lines + 0.6;
}

function setTextareaHeight(plusOne) {
    let textarea = getTextArea();
    if (!isReduced) {
        textarea.style["height"] = "";
        return;
    }
    plusOne = !!plusOne;
    let lines = countLines(textarea.value);

    if (!plusOne && lines === 1) {
        textarea.style["height"] = "";
        return;
    }

    if (plusOne) {
        lines += 1;
    }

    let height = computeHeight(lines);
    textarea.style["height"] = `${height}rem`;
}

function editLastMessageIfArrowUp(event) {
    // Flèche haut dans une zone de saisie vide : modifier son dernier message
    if (event.key !== "ArrowUp" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) {
        return;
    }
    if (getTextArea().value !== "") {
        return;
    }
    let editButtons = document.querySelectorAll("#jvchat-main .jvchat-message:not(.jvchat-message-deleted) .jvchat-edit");
    let lastEditButton = editButtons[editButtons.length - 1];
    if (!lastEditButton) {
        return;
    }
    event.preventDefault();
    let bloc = lastEditButton.closest(".jvchat-message");
    let openedTextarea = bloc.querySelector(".jvchat-edition:not(.jvchat-hide) .jvchat-edition-textarea");
    if (openedTextarea) {
        editReturnFocus = true;
        openedTextarea.focus();
        return;
    }
    requestMessageDataForEdit(bloc.getAttribute("jvchat-id"), bloc, true);
}

function postMessageIfEnter(event) {
    if (isReduced && (event.which == 13 || event.keyCode == 13)) {
        if (event.shiftKey) {
            let isDown = isScrollDown();
            setTextareaHeight(true);
            if (isDown) {
                setScrollDown();
            }
        } else {
            event.preventDefault();
            postJvcMessage();
        }
    }
}

function makeFormData(dict) {
    var formData = new FormData();
    for (let key in dict) {
        formData.append(key, dict[key]);
    }
    return formData;
}

function getMessages(document, payload) {
    // New structure: div.messageUser#message-XXXXXXX
    let blocMessages = document.querySelectorAll(".messageUser.js-hybrid-component, .bloc-message-forum");
    let payloadMessages = indexPayloadMessages(payload);
    let page = getPage(document);
    let messages = [];
    for (let bloc of blocMessages) {
        if (bloc.children.length === 0) continue; // Bloc blacklist sans DOM : évite un crash dans parseMessage
        let message = parseMessage(bloc, payloadMessages);
        message.page = page;
        messages.push(message);
    }
    return messages;
}

function findDeletedMessages(res, requestTimestamp) {
    let page = getPage(res);
    let blocMessages = res.querySelectorAll(".messageUser.js-hybrid-component, .bloc-message-forum");

    let newIds = []
    let newDates = [];

    for (let bloc of blocMessages) {
        if (bloc.children.length === 0) continue; // Bloc blacklist sans DOM
        let id;
        if (bloc.classList.contains("messageUser")) {
            id = parseInt(bloc.id.replace("message-", ""));
        } else {
            id = parseInt(bloc.getAttribute("data-id"));
        }
        let dateElem = bloc.querySelector(".messageUser__date, .bloc-date-msg");
        let date = dateElem ? dateElem.textContent.trim() : "";
        newIds.push(id);
        newDates.push(date);
    }

    if (!Object.prototype.hasOwnProperty.call(messagesByPage, page)) {
        messagesByPage[page] = [newIds, newDates];
        return;
    }

    let [regIds, regDates] = messagesByPage[page];

    let regLength = regIds.length;
    let newLength = newIds.length;

    messagesByPage[page] = [newIds, newDates];

    for (let i = 0; i < newLength; i++) {
        let id = newIds[i];

        if (!Object.prototype.hasOwnProperty.call(lastEditionTime, id)) {
            continue;
        }

        let [timestamp, edition, deleted] = lastEditionTime[id];

        // Message "ressuscité" (parfois bug, message peut disparaître)
        if (deleted) {
            let msg = document.querySelector(`.jvchat-message[jvchat-id="${id}"]`);
            if (msg) {
                msg.classList.remove("jvchat-message-deleted");
                lastEditionTime[id] = [timestamp, edition, false];
            }
        }
    }

    if (regLength === 0) {
        return;
    }

    if (regLength <= newLength && regIds[0] === newIds[0] && regIds[regLength - 1] === newIds[regLength - 1]) {
        return;
    }

    let after = new Set(newIds);
    let isFirst = true;

    for (let i = 0; i < regIds.length; i++) {
        let id = regIds[i];
        if (after.has(id)) {
            isFirst = false;
            continue;
        }

        // Pas enregistré => blacklist
        if (!Object.prototype.hasOwnProperty.call(lastEditionTime, id)) {
            continue;
        }

        let [timestamp, edition, _] = lastEditionTime[id];

        if (timestamp >= requestTimestamp) {
            continue;
        }

        // Si message en début de page : vérifier qu'il n'est pas sur la page précédente
        // Vérifier aussi les début/fin de page en cas de PEMT, car 2 messages peuvent être "swap"
        if (isFirst || (regDates[i] === newDates[0]) || (newLength === 20 && regDates[i] === newDates[19])) {
            checkDeleted(id);
            continue;
        }

        let msg = document.querySelector(`.jvchat-message[jvchat-id="${id}"]`);
        if (msg) {
            msg.classList.add("jvchat-message-deleted");
            lastEditionTime[id] = [timestamp, edition, true];
        }
    }
}

function formatDate(date) {
    let now = new Date();
    try {
        now = new Date(now.toLocaleString('en-US', { timeZone: "Europe/Paris" }));
    } catch (e) {
        console.error(e);
    }
    let day = date.getDate();
    let month = date.getMonth();
    let year = date.getFullYear();
    if (now.getDate() === day && now.getMonth() === month && now.getFullYear() === year) {
        return `${date.getHours().toString().padStart(2, "0")}:${date.getMinutes().toString().padStart(2, "0")}:${date.getSeconds().toString().padStart(2, "0")}`;
    } else {
        return `${day.toString().padStart(2, "0")}/${(month + 1).toString().padStart(2, "0")}/${year}`;
    }
}

function makeMessage(message) {
    let content = message.content;
    fixMessage(content);
    detectMosaic(content);
    improveImages(content);
    let id = message.id;
    let avatar = message.avatar;
    let toQuoteDate = message.dateString;
    let titleDate = message.dateString;
    let textDate = formatDate(message.date);
    if (message.edited !== undefined) {
        textDate += "*";
        titleDate += ` (édité à ${message.edited})`;
    }
    let exists = avatar !== undefined;
    let author = exists ? message.author : `<i>${message.author}</i>`;
    let roleLabel = { admin: "Administrateur", moderator: "Modérateur" }[message.role];
    let authorClass = roleLabel ? `jvchat-author jvchat-author-${message.role}` : "jvchat-author";
    let authorRoleTitle = roleLabel ? `title="${roleLabel}"` : "";
    let authorHref = exists ? `href="https://www.jeuxvideo.com/profil/${author.toLowerCase()}?mode=infos"` : "";
    let authorTitle = exists ? `title="Ouvrir le profil de ${author}"` : "";
    let authorAvatarHidden = exists ? "" : "class='jvchat-hide-visibility'";

    let editionButtonHtml = "";
    let own = currentUser && currentUser.author && message.author.toLowerCase() === currentUser.author.toLowerCase();
    if (own) {
        editionButtonHtml = `<span class="jvchat-edit jvchat-picto" title="Modifier" data-message-id="${id}"></span>`;
        ownMessageDates.add(normalizeQuoteDate(message.dateString));
    }
    let deletionSpan = '<span class="jvchat-delete jvchat-picto" title="Supprimer"></span>';
    let deletion = (currentUser.author === undefined) || (message.author.toLowerCase() !== currentUser.author.toLowerCase()) ? "" : deletionSpan;

    // Les deux recherches sont faites : la mise en évidence du pseudo ne dépend pas d'une citation
    let hasMention = !own && highlightMentions(content);
    message.mentioned = hasMention || (!own && isQuoteOfCurrentUser(content));
    let messageClass = message.mentioned ? "jvchat-message jvchat-mentioned" : "jvchat-message";

    let html =
        `<div class="jvchat-bloc-message">
            <div class="${messageClass}" jvchat-id=${id} jvchat-page="${message.page}">
                <div>
                    <a ${authorAvatarHidden} ${authorHref} target="_blank" ${authorTitle}>
                        <div class="jvchat-bloc-avatar jvchat-rounded" style="background-image: url(${avatar})"></div>
                    </a>
                </div>
                <div class="jvchat-bloc-author-content">
                    <div class="jvchat-toolbar">
                        <h5 class="${authorClass}" ${authorRoleTitle}>${author}</h5>
                        <div class="jvchat-tooltip">
                            ${deletion}
                            ${editionButtonHtml}
                            <span class="jvchat-picto jvchat-quote" title="Citer"></span>
                            ${message.signaler}
                            <small class="jvchat-date" to-quote="${toQuoteDate}" title="${titleDate}">${textDate}</small>
                        </div>
                    </div>
                    <div class="jvchat-content">${content.outerHTML}</div>
                    <div class="jvchat-edition jvchat-hide">
                    </div>
                </div>
            </div>
            <hr class="jvchat-ruler">
        </div>`;
    return html;
}

function parseDate(string) {
    let [date, time] = string.toLowerCase().split("à");
    let [day, month, year] = date.trim().split(" ");
    let [hour, minute, second] = time.trim().split(":");
    let monthIndex = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"].indexOf(month.trim().toLowerCase());
    return new Date(parseInt(year), monthIndex, parseInt(day), parseInt(hour), parseInt(minute), parseInt(second));
}

function buildJvcodeFromNode(node, isRoot, isUnorderedList) {
    // Convertit un noeud DOM rendu par JVC en JVCode éditable : restitue la mise
    // en forme (gras, italique, souligné, barré), les listes, les spoils, le code,
    // les vidéos youtube, les liens, les stickers et les citations imbriquées
    // (chaque niveau de citation préfixe ses lignes avec "> ").
    let out = "";
    let previousWasParagraph = false;
    let beginsWithSpoiler = false;

    for (let child of node.childNodes) {
        let name = child.nodeName;

        switch (name) {
            case "P": {
                out += buildJvcodeFromNode(child) + "\n\n";
                break;
            }
            case "STRONG": {
                out += "'''" + buildJvcodeFromNode(child) + "'''";
                break;
            }
            case "U": {
                out += "<u>" + buildJvcodeFromNode(child) + "</u>";
                break;
            }
            case "S": {
                out += "<s>" + buildJvcodeFromNode(child) + "</s>";
                break;
            }
            case "EM": {
                out += "''" + buildJvcodeFromNode(child) + "''";
                break;
            }
            case "BR": {
                out += "\n";
                break;
            }
            case "UL": {
                out += buildJvcodeFromNode(child, false, true) + "\n\n";
                break;
            }
            case "OL": {
                out += buildJvcodeFromNode(child, false, false) + "\n\n";
                break;
            }
            case "LI": {
                out += (isUnorderedList === true ? "* " : "# ") + buildJvcodeFromNode(child) + "\n";
                break;
            }
            case "DIV": {
                let classList = child.classList;
                if (classList.contains("message__spoil")) {
                    if (out === "") {
                        beginsWithSpoiler = true;
                    }
                    out += "<spoil>" + buildJvcodeFromNode(child) + "</spoil>\n\n";
                } else if (classList.contains("message__spoilContent")) {
                    out += buildJvcodeFromNode(child);
                } else if (classList.contains("player-contenu")) {
                    let iframe = child.getElementsByTagName("iframe")[0];
                    if (iframe) {
                        let match = iframe.src.match(/youtube\.com\/embed\/([A-Za-z0-9_-]+)/);
                        if (match) {
                            out += "[[youtube:" + match[1] + "]]\n\n";
                        }
                    }
                }
                break;
            }
            case "SPAN": {
                let classList = child.classList;
                if (classList.contains("message__spoil")) {
                    out += "<spoil>" + buildJvcodeFromNode(child) + "</spoil>";
                } else if (classList.contains("message__spoilContent") || classList.contains("jvchat-mention")) {
                    out += buildJvcodeFromNode(child);
                }
                break;
            }
            case "LABEL":
            case "INPUT": {
                break;
            }
            case "IMG": {
                out += child.alt;
                break;
            }
            case "A": {
                // Conserve le texte si c'est un pseudo mis en avant (plugin Déboucled),
                // sinon on garde l'URL brute du lien.
                if (child.classList.contains("deboucled-highlighted")) {
                    out += buildJvcodeFromNode(child);
                } else if (child.href) {
                    out += child.href;
                } else {
                    out += buildJvcodeFromNode(child);
                }
                break;
            }
            case "PRE": {
                out += buildJvcodeFromNode(child) + "\n\n";
                break;
            }
            case "CODE": {
                out += "<code>" + child.textContent + "</code>";
                break;
            }
            case "BLOCKQUOTE": {
                let nested = buildJvcodeFromNode(child).replace(/^/gm, '> ');
                if (previousWasParagraph) {
                    out = out.trimEnd() + "\n" + nested + "\n\n";
                } else {
                    out += nested + "\n\n";
                }
                break;
            }
            case "#text": {
                // Ignore le texte "vide" entourant la racine, mais conserve un
                // éventuel texte significatif directement attaché à celle-ci.
                if (!isRoot || child.textContent.trim() !== "") {
                    out += child.textContent;
                    if (isRoot && !out.endsWith("\n")) {
                        out += "\n";
                    }
                }
                break;
            }
            default: {
                break;
            }
        }

        previousWasParagraph = (name === "P");
    }

    out = out.replace(/(\n){3,}/g, '\n\n');

    if (beginsWithSpoiler && isRoot) {
        out = "\n" + out.trimEnd();
    } else {
        out = out.trim();
    }

    if (isRoot) {
        out = out.replace(/^/gm, '> ');
    }

    return out;
}

function buildQuoteEvent(messageId) {
    const message = document.querySelector(`.jvchat-message[jvchat-id='${messageId}']`);
    const quoteButton = message.querySelector('.jvchat-quote');
    const author = message.querySelector('.jvchat-author').textContent.trim();
    const date = message.querySelector('.jvchat-date').getAttribute('to-quote');
    quoteButton.addEventListener('click', async () => {
        let textarea = getTextArea();
        if (!textarea) {
            displayError("Impossible de trouver l'éditeur de message");
            return;
        }
        if (isReduced) {
            toggleTextarea();
        }

        // Citation : on reconstruit le JVCode à partir du DOM JVChat via
        // buildJvcodeFromNode (mise en forme, spoil, listes, citations imbriquées,
        // youtube, liens, stickers...).
        const txtMsg = message.querySelector('.txt-msg');
        let quoted = txtMsg ? buildJvcodeFromNode(txtMsg, true) : "";
        let content = `> Le ${date} '''${author}''' a écrit :\n${quoted}\n\n`;

        insertAtCursor(textarea, content);
        textarea.focus();
    });
}

function addMessages(messages, editing, requestTimestamp) {
    let main = document.getElementById("jvchat-main");
    let hasNewMessages = false;
    let init = true;
    let toInsert = "";
    let newMessagesIds = [];
    let newMentionsIds = [];
    for (let message of messages) {
        let date = message.date;
        let id = message.id;

        if (init === true && !editing) {
            init = false;
            let now = new Date();
            let delta = now - date;
            if (delta > 5 * 60 * 1000 + checkEditedInterval) {
                shouldCheckEdited = false;
            } else {
                shouldCheckEdited = true;
            }
        }

        if (message.blacklisted) {
            continue;
        }

        if (firstMessageId === undefined) {
            firstMessageId = id;
            firstMessageDate = date;
        }

        // Attention à 2 choses: le changement d'heure et le fait qu'un message suivant un autre peut avoir un id inférieur au précédent
        if (id < firstMessageId && date < firstMessageDate) {
            continue;
        }

        let referenced = Object.prototype.hasOwnProperty.call(lastEditionTime, id);
        let edited = message.edited;

        if (referenced) {
            let [timestamp, edition, deleted] = lastEditionTime[id];
            if (deleted) {
                continue;
            }
            if (timestamp >= requestTimestamp || edition === edited) {
                continue;
            }
        }

        let newBloc = makeMessage(message);

        lastEditionTime[id] = [requestTimestamp, edited, false];

        if (referenced) {
            let selector = `.jvchat-message[jvchat-id="${id}"]`;
            let oldBloc = main.querySelector(selector).closest(".jvchat-bloc-message");
            let isDown = isScrollDown();
            oldBloc.outerHTML = newBloc;
            if (isDown) {
                setScrollDown();
            }
            buildQuoteEvent(id);
            let event = new CustomEvent('jvchat:newmessage', { 'detail': { id: id, isEdit: true } });
            dispatchEvent(event);
            continue;
        }

        hasNewMessages = true;
        if (nbNewMessage === 0 && document.hidden) {
            let hrs = document.getElementsByClassName("jvchat-ruler");
            let lastHr = hrs[hrs.length - 1];
            lastHr.setAttribute("id", "jvchat-ruler-new");
        }

        toInsert += newBloc;
        newMessagesIds.push(id);
        if (message.mentioned) {
            newMentionsIds.push(id);
        }
        nbNewMessage++;
    }

    if (toInsert !== "") {
        let isDown = isScrollDown();
        main.insertAdjacentHTML("beforeend", toInsert);
        if (isDown) {
            setScrollDown();
        } else {
            // L'utilisateur a remonté le fil : on signale les nouveaux messages au lieu de le faire défiler
            unseenMessages += newMessagesIds.length;
            updateNewMessagesPill();
        }
    }

    if (editing) {
        return;
    }

    if (isScrollDown()) {
        let blocMessages = main.getElementsByClassName("jvchat-bloc-message");
        let nb = blocMessages.length;
        if (nb > maxDisplayedMessages) {
            let lastRemoved = undefined;
            for (let i = 0; i < nb - maxDisplayedMessages; i++) {
                lastRemoved = blocMessages[0].getElementsByClassName("jvchat-message")[0];
                delete lastEditionTime[lastRemoved.getAttribute("jvchat-id")];
                delete reportUrls[lastRemoved.getAttribute("jvchat-id")];
                main.removeChild(blocMessages[0]);
            }
            resetHistoryStart(lastRemoved);
            setScrollDown();
        }
    }

    if (hasNewMessages) {
        if (!turboActivated && !refreshDegraded) {
            decreaseUpdateInterval();
        }
        if (document.hidden) {
            setFavicon(nbNewMessage > 99 ? 99 : nbNewMessage);
            if (configuration["play_sound"]) {
                ringBell.pause();
                ringBell.currentTime = 0;
                ringBell.play();
            }
        }
        for (let newMessageId of newMessagesIds) {
            buildQuoteEvent(newMessageId);
            let event = new CustomEvent('jvchat:newmessage', { 'detail': { id: newMessageId, isEdit: false } });
            dispatchEvent(event);
        }
        notifyMentions(newMentionsIds);
    } else {
        if (!turboActivated && !refreshDegraded) {
            increaseUpdateInterval();
        }
    }
    // Nouvelles mentions, ou mention non lue sortie du fil avec les messages les plus anciens
    updateMentionsPill();
}

function submitSondageAnswer(event) {
    let target = event.target;
    if (!target) {
        return;
    }
    if (target.classList.contains("click-sondage")) {
        let reponseNum = parseInt(target.getAttribute("sondage-reponse-num"));
        let sondageId = sondageChoices[reponseNum]["sondageId"];
        let reponseId = sondageChoices[reponseNum]["responseId"];

        const payload = getActivePayload();
        // Approche payload (primaire) : topicId et ajax_hash issus du payload.
        // Fallback (ancienne approche) : id extrait de l'URL + token global / freshHash.
        let topicId = payload?.topicId ?? urlToFetch["ids"].split("-")[2];
        let hash = payload?.survey?.ajaxToken || surveyAjaxToken || freshHash;
        let body = `ajax_hash=${encodeURIComponent(hash)}&id_topic=${encodeURIComponent(topicId)}&id_sondage=${encodeURIComponent(sondageId)}&id_sondage_reponse=${encodeURIComponent(reponseId)}`;

        fetch("https://www.jeuxvideo.com/forums/survey/vote", {
            method: "POST",
            credentials: "include",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
                "x-requested-with": "XMLHttpRequest",
                "Accept": "application/json"
            },
            body: body
        }).then(function (response) {
            if (!response.ok) {
                addAlertbox("danger", `Erreur lors du vote (${response.status})`);
                return;
            }
            return response.json();
        }).then(function (res) {
            if (!res) return;
            if (res.erreur && res.erreur.length > 0) {
                for (let err of res.erreur) {
                    addAlertbox("danger", err);
                }
                return;
            }
            // Response contains updated survey data
            if (res.survey || res.data) {
                let surveyData = res.survey ? res.survey.data || res.survey : res.data;
                let sondage = {
                    answered: true,
                    intitule: surveyData.title || document.getElementById("jvchat-sondage-intitule").textContent,
                    results: (surveyData.responses || []).map(function (r) {
                        return { response: r.text || "", pourcent: r.percentage || 0, sondageId: surveyData.id, responseId: r.id };
                    }),
                    votes: surveyData.totalResponses || 0
                };
                setSondage(sondage);
            } else if (res.html) {
                // Legacy: response contains HTML
                let dom = document.createElement("html");
                dom.innerHTML = res.html;
                let sondage = parseSondage(dom);
                if (sondage) {
                    setSondage(sondage);
                } else {
                    addAlertbox("warning", "Erreur lors de la récupération du sondage");
                }
            } else {
                // Minimal fallback: mark as answered
                addAlertbox("success", "Vote enregistré");
                let currentSondage = parseSondage(document);
                if (currentSondage) {
                    currentSondage.answered = true;
                    setSondage(currentSondage);
                }
            }
        }).catch(function (err) {
            addAlertbox("danger", "Erreur réseau lors du vote");
        });
    }
}

function setSondage(sondage) {
    let choix = document.getElementById("jvchat-sondage-choix");

    if (sondage["answered"]) {
        choix.removeEventListener("click", submitSondageAnswer);
        choix.classList.remove("notanswered");
    } else {
        if (!sondageChoices) {
            sondageChoices = sondage["results"];
        }
        choix.addEventListener("click", submitSondageAnswer);
        choix.classList.add("notanswered");
    }

    if (!choix.firstChild) {
        document.getElementById("jvchat-sondage-intitule").innerHTML = escapeHtml(sondage["intitule"]);
        let results = sondage["results"];
        for (let i = 0; i < results.length; i++) {
            let res = results[i];
            let tr = `<tr><td class="result-pourcent"><div class="pourcent">${res["pourcent"]} %</div><div class="back-barre"><span style="width: ${res["pourcent"]}%;"></span></div></td><td class="reponse"><div class="click-sondage" sondage-reponse-num="${i}">${escapeHtml(res["response"])}</div></td></tr>`;
            choix.insertAdjacentHTML("beforeend", tr);
        }
    } else {
        let trs = choix.getElementsByClassName("result-pourcent");
        let len = Math.min(trs.length, sondage["results"].length);
        for (let i = 0; i < len; i++) {
            let res = sondage["results"][i];
            let tr = trs[i];
            tr.getElementsByClassName("pourcent")[0].innerHTML = `${res["pourcent"]} %`;
            tr.getElementsByTagName("span")[0].style["width"] = `${res["pourcent"]}%`;
        }
    }

    document.getElementById("jvchat-sondage-votes").innerHTML = `(${sondage["votes"]} votes)`;
}

function setUser(document, user) {
    let isConnected = (user.author !== undefined);

    if (isConnected) {
        if (user.author !== currentUser.author) {
            let pseudo = document.getElementById("jvchat-user-pseudo");
            pseudo.innerHTML = user.author;
            let avatarLink = document.getElementById("jvchat-user-avatar-link");
            let notifLink = document.getElementById("jvchat-user-notif-link");
            avatarLink.setAttribute("href", `https://www.jeuxvideo.com/profil/${user.author.toLowerCase()}?mode=infos`);
            notifLink.setAttribute("href", `https://www.jeuxvideo.com/profil/${user.author.toLowerCase()}?mode=abonnements`);
        }

        if (user.avatar !== currentUser.avatar) {
            let avatar = document.getElementById("jvchat-user-avatar");
            avatar.style["background-image"] = `url("${user.avatar}")`;
        }

        if (user.mp !== currentUser.mp) {
            let mp = document.getElementById("jvchat-user-mp");
            mp.setAttribute("data-val", user.mp);
            if (user.mp > 0) {
                mp.classList.add("has-notif");
            } else {
                mp.classList.remove("has-notif");
            }
        }

        if (user.notif !== currentUser.notif) {
            let notif = document.getElementById("jvchat-user-notif");
            notif.setAttribute("data-val", user.notif);
            if (user.notif > 0) {
                notif.classList.add("has-notif");
            } else {
                notif.classList.remove("has-notif");
            }
        }
    }

    if ((userConnected === undefined && isConnected) || (userConnected !== undefined && isConnected !== userConnected)) {
        document.getElementById("jvchat-profil").classList.toggle("jvchat-hide");
        // Pas de formulaire de réponse sur un topic verrouillé
        let form = document.getElementById("bloc-formulaire-forum");
        if (form) {
            let isDown = isScrollDown();
            form.classList.toggle("jvchat-hide");
            if (isDown) {
                setScrollDown();
            }
        }
    }

    if (userConnected !== undefined) {
        if (isConnected && !userConnected) {
            addAlertbox("success", "Vous êtes désormais connecté");
        } else if (!isConnected && userConnected) {
            addAlertbox("warning", "Vous avez été déconnecté");
        }
    }

    userConnected = isConnected;
    currentUser = user;
}

function setTopicTitle(document, topicTitle) {
    if (topicTitle !== currentTopicTitle) {
        currentTopicTitle = topicTitle;
        document.getElementById("jvchat-topic-title").innerHTML = escapeHtml(topicTitle);
    }
}

function setTopicNbConnected(document, nbConnected) {
    let txt = `${nbConnected} connectés`;
    if (!(nbConnected > 1)) {
        if (nbConnected === undefined) {
            txt = "? connectés";
        } else {
            txt = txt.slice(0, -1);
        }
    }
    document.getElementById("jvchat-topic-nb-connected").innerHTML = txt;
}

function setTopicNbMessages(document, nbMessages) {
    let txt = `${nbMessages} messages`;
    if (!(nbMessages > 1)) {
        if (nbMessages === undefined) {
            txt = "? messages";
        } else {
            txt = txt.slice(0, -1);
        }
    }
    document.getElementById("jvchat-topic-nb-messages").innerHTML = txt;
    if (nbMessages !== undefined) {
        topicNbMessages = nbMessages;
    }
}

function hideCloudfareInfo() {
    function hideElement(el) {
        if (el) el.classList.add("jvchat-hide");
    }
    const observer = new MutationObserver(() => {
        let cfInfo = document.querySelector(".js-captcha-logo");
        if (cfInfo) hideElement(cfInfo.parentElement);
    });
    observer.observe(document.body, {
        childList: true,
        subtree: true
    });
}

function triggerJVChat() {
    // TamperMonkey / Chrome bug: https://github.com/Tampermonkey/tampermonkey/issues/705#issuecomment-493895776
    if (window) {
        if (window.clearTimeout) {
            window.clearTimeout = window.clearTimeout.bind(window);
        }
        if (window.clearInterval) {
            window.clearInterval = window.clearInterval.bind(window);
        }
        if (window.setTimeout) {
            window.setTimeout = window.setTimeout.bind(window);
        }
        if (window.setInterval) {
            window.setInterval = window.setInterval.bind(window);
        }
        window.onbeforeunload = function (event) {
            leavingTopic = true;
        }
    }

    // JVChat est (re)lancé sur ce topic : l'activation automatique y redevient possible
    setTopicFlag(autoStartOffKey, false);
    setTopicFlag(resumeKey, false);

    freshHash = getHash(document);
    freshDeletionHash = getDeletionHash(document);
    freshForm = getForm(document);
    freshPayload = getPayload(document);

    hideCloudfareInfo();

    favicon = makeFavicon();

    let topicUrl = document.URL;
    let topic = parseTopicInfo(document);
    let user = parseUserInfo(document);
    let sondage = parseSondage(document);

    urlToFetch = parseURL(topicUrl);
    urlToFetch.page = 1;
    urlToFetch.anchor = "";

    urlToRefreshInfos = parseURL(topicUrl);
    urlToRefreshInfos.page = 1;
    urlToRefreshInfos.anchor = "";

    urlToCheckEdited = parseURL(topicUrl);
    urlToCheckEdited.page = 1;
    urlToCheckEdited.anchor = "";

    urlToHistory = parseURL(topicUrl);
    urlToHistory.anchor = "";

    configuration = defaultConfig();
    loadConfig();

    ringBell = new Audio(configuration["sound"]);

    clearPage(document);

    setUser(document, user);
    setTopicTitle(document, topic.title);
    setTopicNbMessages(document, undefined);
    setTopicNbConnected(document, topic.connected);

    if (sondage) {
        document.getElementById("jvchat-sondage").classList.remove("jvchat-hide")
        setSondage(sondage);
    }

    document.getElementById("jvchat-topic-title").setAttribute("href", buildURL(urlToFetch));

    let forum = getForum(document);
    let forumSide = document.getElementById("jvchat-forum-title");
    forumSide.setAttribute("href", forum.href);
    forumSide.innerHTML = escapeHtml(forum.title);

    let defaultReduced = configuration["default_reduced"];
    let messageTopic = getTextArea();

    if (messageTopic && (defaultReduced === false || (messageTopic.value !== ""))) {
        toggleTextarea();
    }

    autoHideTurnstileErrorMessages();

    let activationEvent = new CustomEvent('jvchat:activation');
    dispatchEvent(activationEvent);

    let page = topic.lastPage > 1 ? topic.lastPage - 1 : topic.lastPage;
    updateMessages(page, true);

    setInterval(tryCatch(checkEdited), checkEditedInterval);
    setInterval(tryCatch(updateRefreshStatus), 1000);

    let activatedEvent = new CustomEvent('jvchat:activated');
    dispatchEvent(activatedEvent);
}

function refreshNoLongerDegraded() {
    removeDegradedRefreshWarning();
    timeoutedDates = [];
    refreshDegraded = false;
    refreshDegradedTimeoutId = -1;
}

function scheduleDegradedRefreshWarning() {
    if (!refreshDegraded) {
        let now = getTimestamp();
        let lookupDate = now - 60 * 1000;
        let nbClean = 0;
        for (let date of timeoutedDates) {
            if (date < lookupDate) {
                nbClean++;
            } else {
                break;
            }
        }
        for (let i = 0; i < nbClean; i++) {
            timeoutedDates.shift();
        }

        timeoutedDates.push(now);

        if (timeoutedDates.length >= 3) {
            refreshDegraded = true;
            updateIntervalIdx = 2;
            setDegradedRefreshWarning();
        } else {
            return;
        }
    }

    if (refreshDegradedTimeoutId !== -1) {
        clearTimeout(refreshDegradedTimeoutId);
    }

    refreshDegradedTimeoutId = setTimeout(tryCatch(refreshNoLongerDegraded), 30000);
}

function updateMessages(page, goToLast) {

    if (postingMessage && turboActivated) {
        // Postpone message fetching, posting the message is priorized
        fetchingMessages = false;
        scheduleUpdate(100, page, goToLast);
        return;
    }

    let cooldown = rateLimitedUntil - getTimestamp();
    if (cooldown > 0) {
        // Erreur 429 en cours : aucune requête avant la fin du délai, même pour une actualisation forcée
        fetchingMessages = false;
        scheduleUpdate(cooldown, page, goToLast);
        return;
    }

    let timestamp = getTimestamp();

    function scheduleNextUpdate(interval, p, goLast) {
        fetchingMessages = false;
        scheduleUpdate(interval, p, goLast);
    };

    function onSuccess(res) {
        rateLimitHits = 0;
        let parsed = parsePage(res, timestamp);
        let lastPage = parsed.lastPage;
        let currPage = parsed.page;
        let interval = getUpdateInterval();
        if (currPage !== undefined && !(page < lastPage && goToLast)) {
            // La dernière page vient d'être affichée : la suite est faite de nouveaux messages
            threadInitialized = true;
        }

        if (page < lastPage && goToLast) {
            updateMessages(page + 1, true);
        } else if (currPage < page || parsed.nbMessagesPage === 0) {  // Bug des messages supprimés
            scheduleNextUpdate(interval, page - 1, false);
        } else if (page > lastPage) {
            updateMessages(lastPage, true);
        } else {
            scheduleNextUpdate(interval, page, true);
        }
    }

    function onError(err, code, details) {
        if (code === 429) {
            scheduleNextUpdate(setRateLimited(details && details.retryAfter), page, true);
            return;
        }
        if (details && details.challenge) {
            // Nouvel essai chaque minute : la vérification a pu être passée dans un autre onglet
            setChallenged();
            scheduleNextUpdate(60000, page, true);
            return;
        }
        if (code === 0) {
            scheduleDegradedRefreshWarning();
            scheduleNextUpdate(turboActivated ? configuration["turbo_delay"] : 10000, page, true);
            return
        }
        if (!isError) {
            isError = true;
            isLocked = false;
            isAlert = false;
            setFixedAlert("danger", err, true);
        }
        scheduleNextUpdate(turboActivated ? configuration["turbo_delay"] : 60000, page, true);
    }

    function onTimeout(_) {
        scheduleDegradedRefreshWarning();
        scheduleNextUpdate(turboActivated ? configuration["turbo_delay"] : 5000, page, true);
    }

    let timeout = 10000;;
    if (turboActivated) {
        timeout = 5000;
    }

    fetchingMessages = true;
    currentFetchedPage = page;
    lastUpdateTimestamp = timestamp;
    updateRefreshStatus();
    urlToFetch.page = page;
    urlToFetch.domain = "https://www.jeuxvideo.com/forums";
    let urlLastPage = buildURL(urlToFetch);
    request("GET", urlLastPage, onSuccess, onError, onTimeout, undefined, false, timeout, turboActivated);
}

function checkEdited() {
    if (!shouldCheckEdited || currentFetchedPage === 1 || isError) {
        return;
    }

    // Mode éco : pas de requête supplémentaire tant que l'onglet est en arrière-plan
    if (document.hidden && !isFastTransportActive()) {
        return;
    }

    urlToCheckEdited.page = currentFetchedPage - 1;
    let urlPrevLastPage = buildURL(urlToCheckEdited);
    let timestamp = getTimestamp();

    function onSuccess(res) {
        let newMessages = [];
        let payloadMessages = indexPayloadMessages(getPayload(res));
        let page = getPage(res);
        let edited = res.querySelectorAll(".messageUser__dateEdit, .info-edition-msg");
        for (let msg of edited) {
            let bloc = msg.closest(".messageUser, .bloc-message-forum");
            let message = parseMessage(bloc, payloadMessages);
            message.page = page;
            newMessages.push(message);
        }
        addMessages(newMessages, true, timestamp, false);
        findDeletedMessages(res, timestamp);
    }

    function onError() { }

    function onTimeout() { }

    request("GET", urlPrevLastPage, onSuccess, onError, onTimeout, undefined, false, 20000);
}

function checkDeleted(id) {
    let url = `https://www.jeuxvideo.com/jvchat/forums/message/${id}`;
    let requestTimestamp = getTimestamp();

    function onSuccess(_) {
        // Le message existe, il a disparu de la page car un message plus ancien a été supprimé
    }

    function onError(_, status) {
        // Message retiré du fil entre-temps
        if (!Object.prototype.hasOwnProperty.call(lastEditionTime, id)) {
            return;
        }
        let [timestamp, edition, deleted] = lastEditionTime[id];

        if (status === 410 && !deleted) {
            if (timestamp >= requestTimestamp) {
                return;
            }

            let msg = document.querySelector(`.jvchat-message[jvchat-id="${id}"]`);
            if (msg) {
                msg.classList.add("jvchat-message-deleted");
                lastEditionTime[id] = [timestamp, edition, true];
            }
        }
    }

    function onTimeout(_) { }

    request("GET", url, onSuccess, onError, onTimeout, undefined, false, 20000, false);
}


function parseAlerts(res) {
    let alerts = [];
    let alertsDiv = res.getElementsByClassName("alert");

    for (let a of alertsDiv) {
        let closable = a.getElementsByClassName("btn-close")[0] !== undefined;
        let type = "danger";
        if (a.classList.contains("alert-warning")) {
            type = "warning";
        } else if (a.classList.contains("alert-success")) {
            type = "success";
        }
        for (let p of a.getElementsByTagName("p")) {
            let message = p.textContent.trim();
            alerts.push({ type: type, message: message, closable: closable });
        }
    }
    return alerts;
}

function increaseUpdateInterval() {
    if (updateIntervalIdx < updateIntervalMax) {
        updateIntervalIdx++;
    }
}

function decreaseUpdateInterval() {
    updateIntervalIdx = transisitions[updateIntervalIdx];
}

function getPayload(doc) {
    // Fast path: if doc is the live document, reuse getForumPayload()
    if (doc === document) {
        try {
            return getForumPayload();
        } catch { /* fall through to script parsing */ }
    }

    const scripts = doc.getElementsByTagName('script');
    let rawPayloadString = null;

    for (let i = 0; i < scripts.length; i++) {
        const scriptContent = scripts[i].textContent || scripts[i].innerText; // textContent est préférable

        if (scriptContent) {
            const match = scriptContent.match(/window\.jvc\.forumsAppPayload\s*=\s*['"]([^'"]+)['"]/);
            if (match && match[1]) {
                rawPayloadString = match[1];
                break;
            }

            const jvcVarMatch = scriptContent.match(/jvc\.forumsAppPayload\s*=\s*['"]([^'"]+)['"]/);
            if (!rawPayloadString && jvcVarMatch && jvcVarMatch[1]) {
                rawPayloadString = jvcVarMatch[1];
                break;
            }
        }
    }

    if (rawPayloadString) {
        const decodedPayload = decodeForumPayloadString(rawPayloadString);
        if (decodedPayload === undefined) {
            console.error("Erreur lors du décodage (gzip/base64) ou du parsing JSON du payload");
            console.error("Payload brut extrait", rawPayloadString); // Pour le débogage
            return null;
        }
        return decodedPayload;
    } else {
        console.warn("La variable window.jvc.forumsAppPayload n'a pas été trouvée dans les balises <script> du DOM fourni.");
        return null;
    }
}

function parsePage(res, requestTimestamp) {
    let error = getTopicError(res);
    if (error !== undefined) {
        if (!isError) {
            updateIntervalIdx = updateIntervalMax;
            isError = true;
            isLocked = false;
            isAlert = false;
            setFixedAlert("danger", error, true);
        }
        return { lastPage: undefined, page: undefined, alert: true, nbMessagesPage: 0 }
    }

    if (isError) {
        isError = false;
        updateIntervalIdx = 2;
        removeFixedAlert(undefined, true);
    }

    let form = getForm(res);
    if (form) {
        freshForm = form;
    }

    let hash = getHash(res);
    if (hash !== undefined) {
        freshHash = hash;
    }

    let deletionHash = getDeletionHash(res);
    if (deletionHash !== undefined) {
        freshDeletionHash = deletionHash;
    }

    let payload = getPayload(res);
    if (payload !== undefined) {
        freshPayload = payload;
    }

    let messages = getMessages(res, payload);
    addMessages(messages, false, requestTimestamp, false);

    let user = parseUserInfo(res);
    setUser(document, user);

    let topic = parseTopicInfo(res);

    if (nextHistoryPage === undefined) {
        // Première page affichée : les messages précédents commencent à la page d'avant
        nextHistoryPage = topic.page - 1;
        updateHistoryLoader();
    }

    findDeletedMessages(res, requestTimestamp);

    let nbMessages = (topic.lastPage - 1) * 20;
    if (topic.page === topic.lastPage) {
        nbMessages += messages.length;
    }
    if (topic.page === topic.lastPage || nbMessages > topicNbMessages) {
        setTopicNbMessages(document, nbMessages);
    }

    setTopicNbConnected(document, topic.connected);



    let lockReason = getTopicLocked(res, payload);
    let isLocked_ = (lockReason !== undefined);
    if (isLocked_ && !isLocked) {
        updateIntervalIdx = updateIntervalMax;
        if (isAlert) {
            // Comme auparavant, les alertes de la page ne sont pas reprises sur un topic verrouillé
            removeFixedAlert(undefined, false);
            isAlert = false;
        }
    } else if (!isLocked_ && isLocked) {
        updateIntervalIdx = 0;
        addAlertbox("success", "Le topic a été dévérouillé");
    }
    setLockNotice(lockReason);
    isLocked = isLocked_;

    let alerts = parseAlerts(res);
    let unclosableAlert = undefined;
    for (let alert of alerts) {
        if (alert.closable) {
            addAlertbox(alert.type, alert.message);
        } else {
            unclosableAlert = alert;
        }
    }

    let isAlert_ = (unclosableAlert !== undefined);
    if (!isLocked) {
        if (isAlert_ && !isAlert) {
            setFixedAlert("warning", unclosableAlert.message, false);
        } else if (!isAlert_ && isAlert) {
            removeFixedAlert(undefined, false);
        }
        isAlert = isAlert_;
    }

    let sondage = parseSondage(res, payload);
    if (sondage) {
        setSondage(sondage);
    }

    return {
        page: topic.page, lastPage: topic.lastPage,
        nbMessagesPage: messages.length, alert: isLocked_ || (alerts.length > 0)
    };
}

function addAlertbox(type, message, duration) {
    // type: success / warning / danger ; duration (ms) : fermeture automatique, sinon l'alerte reste affichée
    let alert = `<div class="alert alert-${type}">
        <button class="close jvchat-alert-close" aria-hidden="true" data-dismiss="alert" type="button">×</button>
        <div class="alert-row">${escapeHtml(message)}</div>
        </div>`;
    let fixedAlert = document.getElementById("jvchat-fixed-alert");
    fixedAlert.insertAdjacentHTML("afterend", alert);
    if (duration) {
        let added = fixedAlert.nextElementSibling;
        setTimeout(() => added.remove(), duration);
    }
}

function setFixedAlert(type, message, changeFavicon) {
    if (changeFavicon) {
        setFavicon("⨯");
    }
    if (configuration["hide_alerts"]) {
        addAlertbox(type, message);
        return
    }
    document.getElementById("jvchat-fixed-alert").getElementsByClassName("alert-row")[0].innerHTML = escapeHtml(message);
    document.getElementById("jvchat-fixed-alert").setAttribute("class", `alert alert-${type}`);
}

function removeFixedAlert(message, changeFavicon) {
    document.getElementById("jvchat-fixed-alert").classList.add("jvchat-hide");
    if (message !== undefined) {
        addAlertbox("success", message);
    }
    if (changeFavicon) {
        if (document.hidden && nbNewMessage > 0) {
            setFavicon(nbNewMessage > 99 ? 99 : nbNewMessage);
        } else {
            setFavicon("");
        }
    }
}

// Topic verrouillé : bandeau au-dessus du fil, qui ne recouvre aucun message (reason undefined :
// topic ouvert). Sans zone de saisie, le bouton « Citer » n'a pas d'usage : il est masqué.
function setLockNotice(reason) {
    let notice = document.getElementById("jvchat-lock-notice");
    let locked = reason !== undefined;
    document.getElementById("jvchat-main").classList.toggle("jvchat-readonly", locked || !getTextArea());
    if (locked) {
        document.getElementById("jvchat-lock-reason").textContent = reason === "" ? "" : ` : ${reason}`;
    }
    let shown = !notice.classList.contains("jvchat-hide");
    if (locked !== shown) {
        // Le bandeau change la hauteur du fil : il reste calé en bas s'il l'était
        let isDown = isScrollDown();
        notice.classList.toggle("jvchat-hide", !locked);
        if (isDown) {
            setScrollDown();
        }
    }
}

function setTurboWarning() {
    let message = "Le mode turbo est resté activé pendant plus d'une minute, les requêtes pour récupérer les nouveaux messages risquent d'être ralenties";
    document.getElementById("jvchat-turbo-warning").getElementsByClassName("alert-row")[0].innerHTML = message;
    document.getElementById("jvchat-turbo-warning").setAttribute("class", "alert alert-warning");
}

function removeTurboWarning() {
    document.getElementById("jvchat-turbo-warning").classList.add("jvchat-hide");
}

function setDegradedRefreshWarning() {
    let message = "Les serveurs de JVC semblent surchargés, l'actualisation des nouveaux messages peut s'en voir dégradée";
    document.getElementById("jvchat-degraded-refresh-warning").getElementsByClassName("alert-row")[0].innerHTML = message;
    document.getElementById("jvchat-degraded-refresh-warning").setAttribute("class", "alert alert-warning");
}

function removeDegradedRefreshWarning() {
    document.getElementById("jvchat-degraded-refresh-warning").classList.add("jvchat-hide");
}

function makeJVChatButton() {
    let cls = 'btn-jvchat';
    // New structure: match buttonsNavbar__button style with highlighted variant
    let btn = `<span class="buttonsNavbar__space"></span><button class="buttonsNavbar__button buttonsNavbar__button--highlighted ${cls}" type="button"><i class="buttonsNavbar__icon icon-comments"></i><div class="buttonsNavbar__label">JVChat</div></button>`;
    // Old structure fallback
    let btnOld = `<button class="btn btn-actu-new-list-forum ${cls}">JVChat</button>`;
    return { newBtn: btn, oldBtn: btnOld };
}

function addJVChatButton(document) {
    let css = `<style type="text/css">
    #forum-main-col .bloc-pre-pagi-forum {
        display: flex;
    }

    #forum-main-col .bloc-pre-pagi-forum .bloc-pre-right {
        position: relative;
        right: unset;
        left: unset;
        top: unset;
        bottom: unset;
        overflow: hidden;
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        margin-top: auto;
        flex: 1;
    }

    #forum-main-col .bloc-pre-pagi-forum .bloc-pre-right button {
        float: right;
        min-width: 5.25rem;
        margin-left: 0.3125rem;
    }

    .btn-jvchat.buttonsNavbar__button {
        font-weight: bold;
    }
    </style>`
    document.head.insertAdjacentHTML("beforeend", css);
    let jvchatButtons = makeJVChatButton();

    // New structure: insert at the end of .buttonsNavbar (after "Actualiser")
    let buttonsNavbar = document.querySelectorAll(".buttonsNavbar");
    for (let bloc of buttonsNavbar) {
        bloc.insertAdjacentHTML('beforeend', jvchatButtons.newBtn);
    }

    // Old structure fallback
    if (buttonsNavbar.length === 0) {
        let blocPreRight = document.getElementsByClassName("bloc-pre-right");
        for (let bloc of blocPreRight) {
            bloc.insertAdjacentHTML('afterbegin', jvchatButtons.oldBtn);
        }
    }
}

function bindJVChatButton(document) {
    let buttons = document.getElementsByClassName('btn-jvchat');
    for (let btn of buttons) {
        btn.addEventListener('click', tryCatch(triggerJVChat));
    }
}

function request(mode, url, callbackSuccess, callbackError, callbackTimeout, data, json, timeout, nocache) {
    json = !!json;
    if (data === undefined) {
        data = null;
    }
    // Seules les pages HTML sont soumises à la limite Cloudflare : les appels JSON, identiques à ceux
    // du site, restent en XHR natif (cookies et jetons de session garantis).
    if (!json && isFastTransportActive()) {
        gmRequest(mode, url, callbackSuccess, callbackError, callbackTimeout, data, timeout, nocache);
    } else {
        xhrRequest(mode, url, callbackSuccess, callbackError, callbackTimeout, data, json, timeout, nocache);
    }
}

function httpErrorMessage(status, statusText) {
    // HTTP/2 ne transmet pas de libellé d'erreur
    return `La requête a retourné une erreur (${status})` + (statusText ? ` : ${statusText}` : "");
}

function xhrRequest(mode, url, callbackSuccess, callbackError, callbackTimeout, data, json, timeout, nocache) {
    let xhr = new XMLHttpRequest();
    xhr.timeout = timeout;

    xhr.ontimeout = tryCatch(function xhrOnTimeout() {
        callbackTimeout(`La délai d'attente de la requête a expiré`);
    });

    xhr.onerror = tryCatch(function xhrOnError() {
        callbackError(`La requête a échoué (${xhr.status}): ${xhr.statusText}`, xhr.status);
    });

    xhr.onabort = tryCatch(function xhrOnAbort() {
        if (!leavingTopic) {
            callbackTimeout(`La requête a été interrompue pour une raison inconnue`);
        }
    });

    xhr.onload = tryCatch(function xhrOnLoad() {
        if (xhr.status !== 200) {
            let details = {
                retryAfter: parseRetryAfter(xhr.getResponseHeader("Retry-After")),
                challenge: xhr.status === 403 && xhr.getResponseHeader("cf-mitigated") === "challenge"
            };
            callbackError(httpErrorMessage(xhr.status, xhr.statusText), xhr.status, details);
            return;
        }
        callbackSuccess(xhr.response, xhr.response.URL);
    });

    xhr.open(mode, url, true);

    if (json) {
        // Mêmes en-têtes que les appels AJAX du site
        xhr.setRequestHeader("Accept", "application/json");
        xhr.setRequestHeader("X-Requested-With", "XMLHttpRequest");
        xhr.responseType = "json";
    } else {
        xhr.responseType = "document";
    }

    if (nocache) {
        xhr.setRequestHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    }

    xhr.send(data);
};

function disableFastTransport() {
    if (fastTransportBroken) {
        return;
    }
    fastTransportBroken = true;
    updateIntervalIdx = 2;
    addAlertbox("warning", "Le mode « Requêtes rapides » ne fonctionne pas avec votre gestionnaire de scripts : JVChat repasse en mode par défaut pour cette session.");
}

// Option "Requêtes rapides" : la page est demandée par le gestionnaire de scripts avec les en-têtes
// d'une navigation, les seuls que Cloudflare ne limite pas (un XHR natif ne peut pas les définir).
function gmRequest(mode, url, callbackSuccess, callbackError, callbackTimeout, data, timeout, nocache) {
    // Jeu d'en-têtes repris du fork de Lantea-Git (issue #17), validé sous Tampermonkey
    let headers = {
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/jxl,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
        "Sec-Fetch-Dest": "document",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Site": "same-origin",
        "Sec-Fetch-User": "?1",
        "Upgrade-Insecure-Requests": "1",
        "Priority": "u=0, i"
    };
    if (nocache) {
        headers["Cache-Control"] = "no-cache, no-store, must-revalidate";
    }

    let fellBack = false;

    // Repli : la même requête en XHR natif. Si elle aboutit, c'est bien le transport GM qui est en
    // cause (typiquement un 403 Cloudflare quand les cookies partitionnés ne sont pas transmis).
    function fallback() {
        if (fellBack) {
            return;
        }
        fellBack = true;
        xhrRequest(mode, url, function fallbackSuccess(res, resUrl) {
            disableFastTransport();
            callbackSuccess(res, resUrl);
        }, callbackError, callbackTimeout, data, false, timeout, nocache);
    }

    try {
        getGmXhr()({
            method: mode,
            url: url,
            headers: headers,
            data: data === null ? undefined : data,
            timeout: timeout,
            // Tampermonkey : transmet les cookies Cloudflare "Partitioned" depuis l'arrière-plan de l'extension
            cookiePartition: { topLevelSite: location.origin },

            onload: tryCatch(function gmOnLoad(res) {
                if (res.status === 403 || res.status === 0) {
                    fallback();
                    return;
                }
                if (res.status !== 200) {
                    let retryAfter = (res.responseHeaders || "").match(/^retry-after:\s*(.+)$/im);
                    let details = { retryAfter: parseRetryAfter(retryAfter ? retryAfter[1].trim() : null) };
                    callbackError(httpErrorMessage(res.status, res.statusText), res.status, details);
                    return;
                }
                let doc = new DOMParser().parseFromString(res.responseText, "text/html");
                callbackSuccess(doc, res.finalUrl);
            }),

            onerror: tryCatch(function gmOnError() {
                fallback();
            }),

            ontimeout: tryCatch(function gmOnTimeout() {
                callbackTimeout(`La délai d'attente de la requête a expiré`);
            }),

            onabort: tryCatch(function gmOnAbort() {
                if (!leavingTopic) {
                    callbackTimeout(`La requête a été interrompue pour une raison inconnue`);
                }
            })
        });
    } catch (err) {
        console.warn("[JVChat] GM_xmlhttpRequest indisponible :", err);
        fallback();
    }
}

// On copie/colle le code de TopicLive et on se sent développeur :)
function makeFavicon() {
    let canvas = document.createElement("canvas");
    canvas.width = 16;
    canvas.height = 16;
    let context = canvas.getContext('2d');
    let image = new Image();
    image.onload = function () {
        faviconLoaded = true;
        setFavicon(faviconTextWhenLoaded);
    }
    image.src = 'data:image/x-icon;base64,AAABAAEAEBAAAAEAIABoBAAAFgAAACgAAAAQAAAAIAAAAAEAIAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAADyZgAA72IAAO9iAADvYQAA7mEAAO9iAADvYgAAAkD9AABA/wAAPv8AAD7/AAA+/wAAPv8AAD7/AAAAAAAAAAAA72IAAO5hAADtYAAA72IABO9iAATtZAYA62kRAP+KAAAAO/8AADv/AAA7/wAAO/8AADz/AAA8/wAAAAAAAAAAAO9iAAHuYQA57mEAie5hAK/uYQCv7mIChexpDzBQP4gAADv/DAA8/3sAPP+XADz/hAA8/xUAPP8AAD7/AAAAAADuYQB77mEA6e5hAP/uYQD/7mEA/+5kBf/laxjh32wVRwA7/zwAPP/1ADz//wA8//0APP9UADz/AAA8/wAAAAAA7mEAoO5hAP3uYQD/7mEA6u5hAPTsZwv/3msd/8RhHMgVP+GdADz//wA8//8APP//ADz/oQA9/wIAPf8AAAAAAO5hAA7uYQCI7mEAke5hACvuYwNb6WoT8NZpHv+hVC37Fz7a9QA8//8APP//ADz//wA8/+AAPP8kADz/AAA+/wDuYQAA7mIABe5iAAXtZAYA7W0WEeNsG9LLZBv/c0pd/wQ8+P8APP//ADz/8AA8//4APP/+ADz/ZQA8/wAAO/8A7mEAAO5hAADuYQAA5G0cAOluGxHaax/Pulwd/z5Cov8APP//ADz/9gA8/4oAPP/tADz//wA8/7IAPf8HADz/AAAAAAAAAAAAAAAAAN1sHwDibh8R0Wcdz5pSNf8UPd7/ADz//wA8/9cAPP8pADz/wwA8//8APP/qADz/MAA8/wAAAAAAAAAAAAAAAADTaCAA2WwhEsVhGc9pSWv/ATz9/wA8//8APP+cADr/AAA8/4MAPP//ADz//wA8/3YAPP8AAAAAAAAAAAAAAAAAx2MeANFnGxKvVyDPNUGw/wA8//8APP/7ADz/VgA8/wAAPP9AADz/8wA8//8APP/BADz/DwAAAAAAAAAAAAAAALhbGwDUXwAShU1H0BA95v8APP//ADz/3QA8/x8APP8AADz/EQA8/8sAPP//ADz/8AA8/0cAAAAAAAAAAAAAAACkUBoAwVIAEkdDlNMBPP3/ADz//wA8/6QAPf8CAD3/AAA7/wAAPP+LADz//wA8//8APP+hAAAAAAAAAAAAAAAAbEVcAG9FVQ0YPtqUADz/uAA8/7YBPP5MADz/AAA8/wAAPP8AADz/OgA8/7MAPP+3ADz/oQAAAAAAAAAAAAAAAAA5/wAAOP8AADv/BQA8/wYAPP4FBzzzAQE8/QAAPf8AADz/AAA9/wEAPP8FADz/BgA8/wYAAAAAAAAAAAAAAAAnP8QAJT/HAAY89gAAPP8AADz/AAM8+QABPP0AAAAAAAA8/wAAPP8AADz/AAA8/wAAPP8AAAMAAAADAAAAAQAAAAEAAAABAAAAAAAAAAAAAAAAAADgAAAA4AAAAOAAAADgAAAA4AAAAOAAAADgAAAA4CAAAA==';
    return { canvas: canvas, context: context, image: image };
};

function setFavicon(txt) {
    if (!faviconLoaded) {
        faviconTextWhenLoaded = txt;
        return;
    }

    let fav = document.getElementById("jvchat-favicon");
    if (fav) {
        fav.parentElement.removeChild(fav);
    }

    favicon.context.clearRect(0, 0, favicon.canvas.width, favicon.canvas.height);
    favicon.context.drawImage(favicon.image, 0, 0);

    if (txt !== '') {
        let context = favicon.context;
        // Compteur de nouveaux messages : orange si l'un d'eux mentionne ou cite le compte
        context.fillStyle = mentionWhileHidden && typeof txt === "number" ? '#da460b' : 'DodgerBlue';
        context.fillRect(0, 0, context.measureText(txt).width + 3, 11);
        context.fillStyle = 'white';
        context.font = 'bold 10px Verdana';
        context.textBaseline = 'bottom';
        context.fillText(txt, 1, 11);
    }

    let url = favicon.canvas.toDataURL('image/png');
    let icon = `<link id="jvchat-favicon" rel="shortcut icon" type="image/png" href="${url}">`;
    document.head.insertAdjacentHTML("beforeend", icon);
}

function insertAtCursor(input, textToInsert) {
    const value = input.value;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const newValue = value.slice(0, start) + textToInsert + value.slice(end);
    setTextAreaValue(input, newValue);
    input.selectionStart = input.selectionEnd = start + textToInsert.length;
}

function dontScrollOnExpand(event) {
    let target = event.target;
    if (!target) {
        return;
    }

    let classes = target.classList;

    if (classes.contains("message__collapsedQuote")) {
        let blockQuote = target.closest("blockquote");
        if (!blockQuote) {
            return;
        }
        let isDown = isScrollDown();
        blockQuote.classList.toggle("message__blockquote--visible");
        if (isDown) {
            setScrollDown();
        }
    } else if (classes.contains("nested-quote-toggle-box")) {
        let blockQuote = target.closest(".blockquote-jv");
        if (!blockQuote) {
            return;
        }
        let isDown = isScrollDown();
        let visible = blockQuote.getAttribute("data-visible");
        let value = visible === "1" ? "" : "1";
        blockQuote.setAttribute('data-visible', value);
        if (isDown) {
            setScrollDown();
        }
    } else if (classes.contains("txt-spoil") || classes.contains("aff-spoil") || classes.contains("masq-spoil")) {
        event.preventDefault();
        let check = target.closest(".bloc-spoil-jv").getElementsByClassName("open-spoil")[0];
        let isDown = isScrollDown();
        check.checked = !check.checked;
        if (isDown) {
            setScrollDown();
        }
    } else if (classes.contains("jvchat-edit")) {
        let bloc = target.closest(".jvchat-message");
        let messageId = target.dataset.messageId || bloc.getAttribute("jvchat-id");
        if (messageId) {
            requestMessageDataForEdit(messageId, bloc);
        }
    } else if (classes.contains("jvchat-delete")) {
        let bloc = target.closest(".jvchat-message");
        event.stopPropagation();
        requestDelete(bloc);
    } else if (classes.contains("jvchat-signal")) {
        let bloc = target.closest(".jvchat-message");
        let messageId = bloc ? bloc.getAttribute("jvchat-id") : undefined;
        // Clic simple : fenêtre de signalement de JVChat. Sinon (Ctrl, Maj, URL de signalement
        // inconnue), le lien ouvre le message en vue classique.
        let plainClick = event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
        if (plainClick && Object.prototype.hasOwnProperty.call(reportUrls, messageId)) {
            event.preventDefault();
            openReport(messageId);
        }
    } else if (classes.contains("jvchat-edition-cancel")) {
        let bloc = target.closest(".jvchat-message");
        let isDown = isScrollDown();
        bloc.getElementsByClassName("jvchat-content")[0].classList.remove("jvchat-hide");
        bloc.getElementsByClassName("jvchat-edition")[0].classList.add("jvchat-hide");
        if (isDown) {
            setScrollDown();
        }
    }
}

function isScrollDown() {
    let element = document.getElementById("jvchat-main");
    // Le navigateur arrondit le défilement au pixel physique : avec un zoom ou un écran où 1 px CSS ne
    // vaut pas 1 px physique, la position la plus basse peut rester à plus d'un pixel du bas.
    return element.scrollHeight - element.clientHeight - element.scrollTop <= 4;
}

function setScrollDown() {
    let element = document.getElementById("jvchat-main");
    element.scrollTop = element.scrollHeight + 10000;
    mainWasDown = true;
}

function rememberScrollPosition() {
    let top = document.getElementById("jvchat-main").scrollTop;
    // Un écart avec la position de référence signale un défilement qui ne vient pas de
    // keepBottomOnResize : il devient la nouvelle référence
    if (Math.abs(top - mainScrollAnchor) >= 1) {
        mainScrollAnchor = top;
    }
    mainWasDown = isScrollDown();
}

// La zone des messages change de hauteur quand la zone de saisie s'agrandit ou se réduit. Le bas du
// fil reste alors en place : les messages sont poussés vers le haut au lieu d'être recouverts, où
// qu'on soit dans le fil, et on reste en bas si on y était.
function keepBottomOnResize() {
    if (typeof ResizeObserver === "undefined") {
        return;
    }
    let main = document.getElementById("jvchat-main");
    let height = undefined;
    new ResizeObserver(tryCatch(function mainResized() {
        let delta = height - main.clientHeight;
        height = main.clientHeight;
        if (mainWasDown) {
            setScrollDown();
            mainScrollAnchor = main.scrollTop;
        } else if (delta) {
            // La référence n'est pas relue dans la page : le navigateur arrondit la position au pixel
            // physique, et l'erreur s'accumulerait à chaque image de la transition
            mainScrollAnchor += delta;
            main.scrollTop = mainScrollAnchor;
        }
        // Ce déplacement n'est pas une remontée du fil par l'utilisateur
        lastMainScrollTop = main.scrollTop;
    })).observe(main);
}

function shouldAutoStart(resumed) {
    try {
        configuration = defaultConfig();
        loadConfig();
    } catch {
        return false;
    }
    if (resumed) {
        return true;
    }
    // Un lien vers un message précis (#post_...) reste en affichage classique
    return configuration["auto_start"] === true && !hasTopicFlag(autoStartOffKey) && !location.hash.startsWith("#post_");
}

function autoStart() {
    // Pas de bouton JVChat : ce n'est pas un topic (page de vérification Cloudflare, erreur...)
    if (!document.querySelector(".btn-jvchat")) {
        return;
    }
    // Rechargement demandé depuis JVChat : on le relance, une seule fois
    let resumed = hasTopicFlag(resumeKey);
    setTopicFlag(resumeKey, false);
    if (!shouldAutoStart(resumed)) {
        return;
    }

    let started = false;
    let observer = undefined;

    function isReady() {
        return !!(getTextArea() && document.querySelector(".postMessage"));
    }

    function start() {
        if (started) {
            return;
        }
        started = true;
        if (observer) {
            observer.disconnect();
        }
        // Rien à faire si l'utilisateur a déjà cliqué sur le bouton JVChat entre-temps
        if (!document.getElementById("jvchat-main")) {
            triggerJVChat();
        }
    }

    // Le formulaire de réponse est rendu par le site après le chargement de la page : JVChat en a
    // besoin, on l'attend donc (5 s au plus), puis on laisse un court délai au site pour finir son rendu.
    if (isReady()) {
        setTimeout(tryCatch(start), autoStartDelay);
        return;
    }
    observer = new MutationObserver(function () {
        if (isReady()) {
            observer.disconnect();
            setTimeout(tryCatch(start), autoStartDelay);
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    setTimeout(tryCatch(start), 5000);
}

function main() {
    function init() {
        addJVChatButton(document);
        bindJVChatButton(document);
        tryCatch(autoStart)();
    }

    // If buttonsNavbar already exists, init immediately
    if (document.querySelector(".buttonsNavbar")) {
        init();
        return;
    }

    // Wait for React to render the buttonsNavbar
    let observer = new MutationObserver(function (mutations, obs) {
        if (document.querySelector(".buttonsNavbar")) {
            obs.disconnect();
            init();
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    // Fallback timeout: if buttonsNavbar never appears, try old structure
    setTimeout(function () {
        observer.disconnect();
        if (!document.querySelector(".btn-jvchat")) {
            init();
        }
    }, 5000);
}

main();
