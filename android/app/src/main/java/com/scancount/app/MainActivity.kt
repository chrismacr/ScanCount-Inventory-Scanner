package com.scancount.app

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Base64
import android.view.HapticFeedbackConstants
import android.webkit.JavascriptInterface
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.getcapacitor.BridgeActivity
import java.io.File
import java.io.FileOutputStream

private class DbfHeaderLayout(
    val recordCount: Long,
    val startOffset: Int,
    val recordLength: Int
)

class MainActivity : BridgeActivity() {

    @Volatile
    private var pendingInstallApkPath: String? = null

    @Volatile
    private var isApkDownloadRunning: Boolean = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Ensure the app layout adjusts properly for system bars and display cutouts (camera holes)
        // Note: We DO NOT pad by WindowInsetsCompat.Type.ime() here because Android's adjustResize
        // (configured in AndroidManifest.xml) already shrinks the WebView when the keyboard opens.
        // Adding IME padding here would double-subtract the keyboard height and crush the screen!
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val contentView = findViewById<android.view.View>(android.R.id.content)
        if (contentView != null) {
            ViewCompat.setOnApplyWindowInsetsListener(contentView) { v, windowInsets ->
                val systemBars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
                )
                val imeInsets = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
                val isKeyboardVisible = windowInsets.isVisible(WindowInsetsCompat.Type.ime())

                // When keyboard is open, hide bottom navigation bar padding so the bottom nav / inputs sit flush above the keyboard
                val bottomPadding = if (isKeyboardVisible) {
                    maxOf(0, imeInsets.bottom - systemBars.bottom)
                } else {
                    systemBars.bottom
                }
                v.setPadding(systemBars.left, systemBars.top, systemBars.right, bottomPadding)
                windowInsets
            }
        }

        // Remove "; wv" from the WebView User-Agent so OAuth providers (like Google Sign-In)
        // do not block authentication with 403 disallowed_useragent inside the APK.
        val currentBridge = bridge
        val webView = currentBridge?.webView
        if (webView != null) {
            val settings = webView.settings
            val originalUA = settings.userAgentString
            if (originalUA != null) {
                val cleanUA = originalUA
                    .replace("; wv", "")
                    .replace("Version/4.0 ", "")
                settings.userAgentString = cleanUA
            }
            settings.javaScriptCanOpenWindowsAutomatically = true
            settings.setSupportMultipleWindows(false)

            // Register native file exporter and haptic engine
            webView.addJavascriptInterface(AndroidExporter(), "AndroidExporter")
        }

        // Intercept Android hardware / gesture Back button so it navigates inside the app instead of exiting MainActivity
        onBackPressedDispatcher.addCallback(
            this,
            object : androidx.activity.OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    val activeWebView = bridge?.webView
                    if (activeWebView != null) {
                        activeWebView.evaluateJavascript(
                            "(function() { if (typeof window.__handleScanCountHardwareBack === 'function') { return window.__handleScanCountHardwareBack(); } var ev = new Event('backbutton', { cancelable: true }); document.dispatchEvent(ev); return true; })();",
                            null
                        )
                    }
                }
            }
        )
    }

    override fun onResume() {
        super.onResume()
        val pendingPath = pendingInstallApkPath
        if (!pendingPath.isNullOrEmpty()) {
            val canInstall = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                packageManager.canRequestPackageInstalls()
            } else {
                true
            }
            if (canInstall) {
                val apkFile = File(pendingPath)
                if (apkFile.exists() && apkFile.length() > 0L) {
                    pendingInstallApkPath = null
                    emitUpdateProgressToJs(
                        phase = "installing",
                        progress = 100,
                        downloadedBytes = apkFile.length(),
                        totalBytes = apkFile.length(),
                        message = "Permission granted. Opening Android installer..."
                    )
                    launchApkInstaller(apkFile)
                }
            }
        }
    }

    private fun isAllowedGithubDownloadHost(host: String?): Boolean {
        val h = (host ?: "").lowercase()
        return h == "github.com" ||
            h == "api.github.com" ||
            h == "objects.githubusercontent.com" ||
            h == "release-assets.githubusercontent.com" ||
            h == "github-releases.githubusercontent.com" ||
            h.endsWith(".githubusercontent.com")
    }

    private fun emitUpdateProgressToJs(
        phase: String,
        progress: Int,
        downloadedBytes: Long,
        totalBytes: Long,
        message: String,
        sha256Verified: Boolean? = null
    ) {
        val payload = org.json.JSONObject().apply {
            put("phase", phase)
            put("progress", progress)
            put("downloadedBytes", downloadedBytes)
            put("totalBytes", totalBytes)
            put("message", message)
            if (sha256Verified != null) {
                put("sha256Verified", sha256Verified)
            }
        }.toString()
        runOnUiThread {
            try {
                bridge?.webView?.evaluateJavascript(
                    "if (typeof window.__onScanCountUpdateProgress === 'function') { window.__onScanCountUpdateProgress($payload); }",
                    null
                )
            } catch (_: Exception) {
            }
        }
    }

    private fun launchApkInstaller(apkFile: File): Boolean {
        return try {
            val contentUri = FileProvider.getUriForFile(
                this@MainActivity,
                "$packageName.fileprovider",
                apkFile
            )
            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(contentUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(installIntent)
            true
        } catch (e: Exception) {
            e.printStackTrace()
            emitUpdateProgressToJs(
                phase = "error",
                progress = 0,
                downloadedBytes = 0L,
                totalBytes = 0L,
                message = "Could not launch Android package installer: ${e.message ?: "unknown error"}"
            )
            false
        }
    }

    inner class AndroidExporter {
        @JavascriptInterface
        fun performHaptic(type: String?) {
            runOnUiThread {
                try {
                    val decorView = window?.decorView
                    val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                        vm?.defaultVibrator
                    } else {
                        @Suppress("DEPRECATION")
                        getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                    }

                    when (type) {
                        "confirm" -> {
                            decorView?.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                            if (vibrator?.hasVibrator() == true) {
                                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                                    vibrator.vibrate(
                                        VibrationEffect.createWaveform(longArrayOf(0, 28, 35, 55), -1)
                                    )
                                } else {
                                    @Suppress("DEPRECATION")
                                    vibrator.vibrate(longArrayOf(0, 28, 35, 55), -1)
                                }
                            }
                        }
                        "scan" -> {
                            decorView?.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                            if (vibrator?.hasVibrator() == true) {
                                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                                    vibrator.vibrate(
                                        VibrationEffect.createOneShot(38, VibrationEffect.DEFAULT_AMPLITUDE)
                                    )
                                } else {
                                    @Suppress("DEPRECATION")
                                    vibrator.vibrate(38)
                                }
                            }
                        }
                        "error" -> {
                            decorView?.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                            if (vibrator?.hasVibrator() == true) {
                                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                                    vibrator.vibrate(
                                        VibrationEffect.createWaveform(longArrayOf(0, 75, 50, 75), -1)
                                    )
                                } else {
                                    @Suppress("DEPRECATION")
                                    vibrator.vibrate(longArrayOf(0, 75, 50, 75), -1)
                                }
                            }
                        }
                        else -> {
                            // Crisp keypad tap
                            decorView?.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                            if (vibrator?.hasVibrator() == true) {
                                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                                    vibrator.vibrate(
                                        VibrationEffect.createOneShot(14, VibrationEffect.DEFAULT_AMPLITUDE)
                                    )
                                } else {
                                    @Suppress("DEPRECATION")
                                    vibrator.vibrate(14)
                                }
                            }
                        }
                    }
                } catch (_: Exception) {
                }
            }
        }

        @JavascriptInterface
        fun saveAndShareBase64File(
            base64Data: String,
            fileName: String,
            mimeType: String,
            title: String?
        ): Boolean {
            runOnUiThread {
                try {
                    val cleanBase64 = if (base64Data.contains(",")) {
                        base64Data.substring(base64Data.indexOf(",") + 1)
                    } else {
                        base64Data
                    }
                    val fileBytes = Base64.decode(cleanBase64, Base64.DEFAULT)

                    // Save to MediaStore.Downloads on Android 10+ so the file is immediately in the Downloads folder
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        try {
                            val values = android.content.ContentValues().apply {
                                put(android.provider.MediaStore.Downloads.DISPLAY_NAME, fileName)
                                put(android.provider.MediaStore.Downloads.MIME_TYPE, mimeType)
                                put(android.provider.MediaStore.Downloads.IS_PENDING, 1)
                            }
                            val resolver = contentResolver
                            val collection = android.provider.MediaStore.Downloads.getContentUri(
                                android.provider.MediaStore.VOLUME_EXTERNAL_PRIMARY
                            )
                            val itemUri = resolver.insert(collection, values)
                            if (itemUri != null) {
                                resolver.openOutputStream(itemUri)?.use { os ->
                                    os.write(fileBytes)
                                    os.flush()
                                }
                                values.clear()
                                values.put(android.provider.MediaStore.Downloads.IS_PENDING, 0)
                                resolver.update(itemUri, values, null, null)
                            }
                        } catch (_: Exception) {
                            // Continue to FileProvider share fallback even if MediaStore fails
                        }
                    }

                    val exportDir = File(cacheDir, "exports")
                    if (!exportDir.exists()) {
                        exportDir.mkdirs()
                    }

                    val outFile = File(exportDir, fileName)
                    FileOutputStream(outFile).use { fos ->
                        fos.write(fileBytes)
                        fos.flush()
                    }

                    val contentUri = FileProvider.getUriForFile(
                        this@MainActivity,
                        "$packageName.fileprovider",
                        outFile
                    )

                    val shareIntent = Intent(Intent.ACTION_SEND).apply {
                        type = mimeType
                        putExtra(Intent.EXTRA_STREAM, contentUri)
                        putExtra(Intent.EXTRA_SUBJECT, fileName)
                        putExtra(Intent.EXTRA_TITLE, fileName)
                        clipData = android.content.ClipData.newRawUri(fileName, contentUri)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }

                    val chooser = Intent.createChooser(
                        shareIntent,
                        "Export $fileName"
                    ).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    startActivity(chooser)
                } catch (e: Exception) {
                    e.printStackTrace()
                }
            }
            return true
        }

        private fun extractDriveConfirmUrlFromHtml(html: String): String? {
            if (!html.contains("download-form", ignoreCase = true) &&
                !html.contains("name=\"uuid\"", ignoreCase = true) &&
                !html.contains("name='uuid'", ignoreCase = true) &&
                !html.contains("name=uuid", ignoreCase = true) &&
                !html.contains("/uc?export=download", ignoreCase = true)
            ) {
                return null
            }

            val params = LinkedHashMap<String, String>()
            val inputRegex = Regex("<input\\b[^>]*>", RegexOption.IGNORE_CASE)
            val nameRegex = Regex("\\bname=(?:[\"']([^\"']+)[\"']|([^\\s>\"']+))", RegexOption.IGNORE_CASE)
            val valRegex = Regex("\\bvalue=(?:[\"']([^\"']*)[\"']|([^\\s>\"']*))", RegexOption.IGNORE_CASE)

            for (match in inputRegex.findAll(html)) {
                val tag = match.value
                val nameMatch = nameRegex.find(tag)
                val valMatch = valRegex.find(tag)
                val name = nameMatch?.groupValues?.getOrNull(1)?.takeIf { it.isNotEmpty() }
                    ?: nameMatch?.groupValues?.getOrNull(2)
                val value = if (valMatch != null) {
                    if (valMatch.groupValues.getOrNull(1)?.isNotEmpty() == true || tag.contains("value=\"\"") || tag.contains("value=''")) {
                        valMatch.groupValues.getOrNull(1) ?: ""
                    } else {
                        valMatch.groupValues.getOrNull(2) ?: ""
                    }
                } else null
                if (!name.isNullOrEmpty() && value != null) {
                    params[name] = value
                }
            }

            if (params.containsKey("uuid") || params.containsKey("confirm")) {
                if (!params.containsKey("export")) params["export"] = "download"
                if (!params.containsKey("confirm")) params["confirm"] = "t"
                val actionRegex = Regex("<form\\b[^>]*\\baction=(?:[\"']([^\"']+)[\"']|([^\\s>\"']+))", RegexOption.IGNORE_CASE)
                val actionMatch = actionRegex.find(html)
                val rawAction = actionMatch?.groupValues?.getOrNull(1)?.takeIf { it.isNotEmpty() }
                    ?: actionMatch?.groupValues?.getOrNull(2)
                val baseUrl = (rawAction ?: "https://drive.usercontent.google.com/download").replace("&amp;", "&")
                val query = params.entries.joinToString("&") { (k, v) ->
                    "${java.net.URLEncoder.encode(k, "UTF-8")}=${java.net.URLEncoder.encode(v, "UTF-8")}"
                }
                val sep = if (baseUrl.contains("?")) "&" else "?"
                return "$baseUrl$sep$query"
            }

            val ucRegex = Regex("href=(?:[\"'](/uc\\?export=download[^\"']+)[\"']|(/uc\\?export=download[^\\s>\"']+))", RegexOption.IGNORE_CASE)
            val ucMatch = ucRegex.find(html)
            val ucPath = ucMatch?.groupValues?.getOrNull(1)?.takeIf { it.isNotEmpty() }
                ?: ucMatch?.groupValues?.getOrNull(2)
            if (!ucPath.isNullOrEmpty()) {
                return "https://drive.google.com${ucPath.replace("&amp;", "&")}"
            }
            return null
        }

        private fun parseDbfHeaderLayout(bytes: ByteArray, validLen: Int = bytes.size): DbfHeaderLayout? {
            if (validLen < 64) return null
            return try {
                val bb = java.nio.ByteBuffer.wrap(bytes, 0, validLen).order(java.nio.ByteOrder.LITTLE_ENDIAN)
                val recordCount = bb.getInt(4).toLong() and 0xFFFFFFFFL
                val headerLength = bb.getShort(8).toInt() and 0xFFFF
                val recordLength = bb.getShort(10).toInt() and 0xFFFF

                if (headerLength < 32 || headerLength >= validLen || recordLength < 4 || recordLength > 65535) {
                    return null
                }

                var startOffset = headerLength
                if (startOffset < validLen && bytes[startOffset] != 0x20.toByte() && bytes[startOffset] != 0x2A.toByte()) {
                    if (startOffset + 1 < validLen && (bytes[startOffset + 1] == 0x20.toByte() || bytes[startOffset + 1] == 0x2A.toByte())) {
                        startOffset = headerLength + 1
                    } else if (startOffset > 32 && (bytes[startOffset - 1] == 0x20.toByte() || bytes[startOffset - 1] == 0x2A.toByte())) {
                        startOffset = headerLength - 1
                    }
                }
                DbfHeaderLayout(recordCount, startOffset, recordLength)
            } catch (_: Throwable) {
                null
            }
        }

        private fun assembleTrimmedDbf(
            headerBytes: ByteArray,
            startOffset: Int,
            tailRecordBytes: ByteArray,
            tailLen: Int,
            recordLength: Int
        ): ByteArray {
            val actualRecords = if (recordLength > 0) tailLen / recordLength else 0
            val usableTailLen = actualRecords * recordLength
            val trimmed = ByteArray(startOffset + usableTailLen + 1)
            System.arraycopy(headerBytes, 0, trimmed, 0, startOffset)
            System.arraycopy(tailRecordBytes, 0, trimmed, startOffset, usableTailLen)
            trimmed[startOffset + usableTailLen] = 0x1A.toByte()

            val outBb = java.nio.ByteBuffer.wrap(trimmed).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            outBb.putInt(4, actualRecords)
            outBb.putShort(8, startOffset.toShort())
            return trimmed
        }

        private fun readExactOrUntilEof(input: java.io.InputStream, maxBytes: Int): ByteArray {
            val out = java.io.ByteArrayOutputStream(minOf(maxBytes, 65536))
            val buf = ByteArray(16384)
            var total = 0
            while (total < maxBytes) {
                val toRead = minOf(buf.size, maxBytes - total)
                val n = input.read(buf, 0, toRead)
                if (n <= 0) break
                out.write(buf, 0, n)
                total += n
            }
            return out.toByteArray()
        }

        private val maxAndroidTailBytes = 12 * 1024 * 1024

        /**
         * Reads a full 200 OK stream using a fixed-size circular ring buffer for huge .DBF files (e.g. 300 MB INVOICE.DBF)
         * so Android JVM memory usage never exceeds ~12 MB.
         */
        private fun readStreamWithDbfTailRingBuffer(
            input: java.io.InputStream,
            maxKeepRecords: Int = 45000
        ): ByteArray {
            val headBytes = readExactOrUntilEof(input, 65536)
            if (headBytes.size < 65536) {
                return headBytes
            }

            // Check if this is an HTML page
            val headSample = String(headBytes, 0, minOf(headBytes.size, 1024), Charsets.UTF_8).trimStart()
            if (headSample.startsWith("<!DOCTYPE", ignoreCase = true) ||
                headSample.startsWith("<html", ignoreCase = true) ||
                headSample.contains("download-form", ignoreCase = true)
            ) {
                val restHtml = readExactOrUntilEof(input, 65536)
                val combined = ByteArray(headBytes.size + restHtml.size)
                System.arraycopy(headBytes, 0, combined, 0, headBytes.size)
                System.arraycopy(restHtml, 0, combined, headBytes.size, restHtml.size)
                return combined
            }

            val layout = parseDbfHeaderLayout(headBytes)
            if (layout == null) {
                // Non-DBF or small file (cap at 25 MB to prevent OOM)
                val rest = readExactOrUntilEof(input, 25 * 1024 * 1024)
                val combined = ByteArray(headBytes.size + rest.size)
                System.arraycopy(headBytes, 0, combined, 0, headBytes.size)
                System.arraycopy(rest, 0, combined, headBytes.size, rest.size)
                return combined
            }

            val startOffset = layout.startOffset
            val recordLength = layout.recordLength
            val effectiveKeepRecords = maxOf(1, minOf(maxKeepRecords, maxAndroidTailBytes / recordLength))
            val ringCapacity = effectiveKeepRecords * recordLength
            val ring = ByteArray(ringCapacity)
            var ringWritePos = 0
            var totalRecordBytesSeen = 0L

            fun pushToRing(src: ByteArray, srcOff: Int, len: Int) {
                var offset = srcOff
                var remaining = len
                while (remaining > 0) {
                    val chunk = minOf(remaining, ringCapacity - ringWritePos)
                    System.arraycopy(src, offset, ring, ringWritePos, chunk)
                    ringWritePos = (ringWritePos + chunk) % ringCapacity
                    offset += chunk
                    remaining -= chunk
                    totalRecordBytesSeen += chunk
                }
            }

            if (headBytes.size > startOffset) {
                pushToRing(headBytes, startOffset, headBytes.size - startOffset)
            }

            val chunkBuf = ByteArray(65536)
            while (true) {
                val n = input.read(chunkBuf)
                if (n <= 0) break
                pushToRing(chunkBuf, 0, n)
            }

            // Strip trailing 0x1A EOF byte if present so record alignment stays exact
            val recLenLong = recordLength.toLong()
            val validRecordBytes = (totalRecordBytesSeen / recLenLong) * recLenLong
            if (totalRecordBytesSeen <= ringCapacity.toLong()) {
                val linear = ByteArray(validRecordBytes.toInt())
                System.arraycopy(ring, 0, linear, 0, validRecordBytes.toInt())
                return assembleTrimmedDbf(headBytes, startOffset, linear, linear.size, recordLength)
            }

            // Unwrap the circular ring buffer aligned to recordLength boundaries.
            // If excessBytes > 0 (e.g., 1 trailing 0x1A EOF byte), those trailing bytes overwrote the
            // first excessBytes of the oldest slot in the ring, so skip 1 record to keep every record intact.
            val excessBytes = (totalRecordBytesSeen - validRecordBytes).toInt()
            val skipRecords = if (excessBytes > 0 && effectiveKeepRecords > 1) 1 else 0
            val usableBytes = (effectiveKeepRecords - skipRecords) * recordLength
            val tailStartInRing = ((ringWritePos - excessBytes + skipRecords * recordLength) % ringCapacity + ringCapacity) % ringCapacity
            val unwrapped = ByteArray(usableBytes)
            val firstPart = minOf(usableBytes, ringCapacity - tailStartInRing)
            System.arraycopy(ring, tailStartInRing, unwrapped, 0, firstPart)
            if (usableBytes > firstPart) {
                System.arraycopy(ring, 0, unwrapped, firstPart, usableBytes - firstPart)
            }
            return assembleTrimmedDbf(headBytes, startOffset, unwrapped, usableBytes, recordLength)
        }

        private fun fetchByteRangeOnce(
            targetUrl: String,
            ua: String,
            cookies: List<String>,
            rangeSpec: String,
            maxBytes: Int
        ): ByteArray? {
            var currentUrl = targetUrl
            for (hop in 0 until 6) {
                val conn = (java.net.URL(currentUrl).openConnection() as java.net.HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    connectTimeout = 20000
                    readTimeout = 45000
                    requestMethod = "GET"
                    setRequestProperty("User-Agent", ua)
                    setRequestProperty("Range", rangeSpec)
                    if (cookies.isNotEmpty()) {
                        setRequestProperty("Cookie", cookies.joinToString("; "))
                    }
                }
                val status = conn.responseCode
                if (status in 300..399) {
                    val loc = conn.getHeaderField("Location")
                    conn.disconnect()
                    if (!loc.isNullOrEmpty()) {
                        currentUrl = java.net.URL(java.net.URL(currentUrl), loc).toString()
                        continue
                    }
                    return null
                }
                if (status == 206 || (status == 200 && rangeSpec.startsWith("bytes=0-"))) {
                    val data = conn.inputStream.use { readExactOrUntilEof(it, maxBytes) }
                    conn.disconnect()
                    if (data.size >= 16) {
                        val headStr = String(data, 0, minOf(data.size, 512), Charsets.UTF_8).trimStart()
                        if (headStr.startsWith("<!DOCTYPE", ignoreCase = true) ||
                            headStr.startsWith("<html", ignoreCase = true) ||
                            headStr.contains("download-form", ignoreCase = true)
                        ) {
                            return null
                        }
                    }
                    return data
                }
                conn.disconnect()
                return null
            }
            return null
        }

        @JavascriptInterface
        fun fetchUrlAsBase64(urlString: String): String {
            return try {
                var currentUrl = urlString
                var redirects = 0
                var disableInitialRange = false
                val cookies = mutableListOf<String>()
                val maxKeepRecords = 45000
                val ua = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"

                while (redirects < 10) {
                    val conn = (java.net.URL(currentUrl).openConnection() as java.net.HttpURLConnection).apply {
                        instanceFollowRedirects = false
                        connectTimeout = 20000
                        readTimeout = 60000
                        requestMethod = "GET"
                        setRequestProperty("User-Agent", ua)
                        // Request only the first 64 KB first! If the server supports HTTP Range (206),
                        // we avoid downloading 300 MB and only fetch the 64 KB header + tail slice!
                        if (!disableInitialRange) {
                            setRequestProperty("Range", "bytes=0-65535")
                        }
                        if (cookies.isNotEmpty()) {
                            setRequestProperty("Cookie", cookies.joinToString("; "))
                        }
                    }

                    val setCookieHeaders = conn.headerFields["Set-Cookie"] ?: conn.headerFields["set-cookie"]
                    if (setCookieHeaders != null) {
                        for (sc in setCookieHeaders) {
                            val pair = sc.substringBefore(";").trim()
                            if (pair.isNotEmpty()) {
                                val key = pair.substringBefore("=")
                                cookies.removeAll { it.startsWith("$key=") }
                                cookies.add(pair)
                            }
                        }
                    }

                    val status = conn.responseCode
                    if (status in 300..399) {
                        val location = conn.getHeaderField("Location")
                        conn.disconnect()
                        if (!location.isNullOrEmpty()) {
                            currentUrl = java.net.URL(java.net.URL(currentUrl), location).toString()
                            redirects++
                            continue
                        }
                    }

                    if (status == 206 && !disableInitialRange) {
                        val contentRange = conn.getHeaderField("Content-Range") ?: conn.getHeaderField("content-range") ?: ""
                        val headBytes = conn.inputStream.use { readExactOrUntilEof(it, 65536) }
                        conn.disconnect()

                        // Check if 206 somehow returned an HTML confirmation page
                        if (headBytes.size >= 16) {
                            val headStr = String(headBytes, 0, minOf(headBytes.size, 1024), Charsets.UTF_8).trimStart()
                            if (headStr.startsWith("<!DOCTYPE", ignoreCase = true) ||
                                headStr.startsWith("<html", ignoreCase = true) ||
                                headStr.contains("download-form", ignoreCase = true)
                            ) {
                                val fullHtml = String(headBytes, Charsets.UTF_8)
                                val confirmedUrl = extractDriveConfirmUrlFromHtml(fullHtml)
                                if (!confirmedUrl.isNullOrEmpty() && confirmedUrl != currentUrl) {
                                    currentUrl = confirmedUrl
                                    redirects++
                                    continue
                                }
                            }
                        }

                        val totalSizeMatch = Regex("/(\\d+)").find(contentRange)
                        val totalFileSize = totalSizeMatch?.groupValues?.getOrNull(1)?.toLongOrNull() ?: -1L
                        val layout = parseDbfHeaderLayout(headBytes)

                        if (layout != null && totalFileSize > layout.startOffset.toLong()) {
                            val physicalMax = ((totalFileSize - layout.startOffset.toLong()) / layout.recordLength.toLong()).toInt()
                            val effectiveKeepRecords = maxOf(1, minOf(maxKeepRecords, maxAndroidTailBytes / layout.recordLength))

                            if (physicalMax > effectiveKeepRecords) {
                                val skipRecords = physicalMax.toLong() - effectiveKeepRecords.toLong()
                                val tailStart = layout.startOffset.toLong() + skipRecords * layout.recordLength.toLong()
                                val tailLen = effectiveKeepRecords * layout.recordLength
                                val tailEnd = tailStart + tailLen.toLong() - 1L

                                var tailBytes = fetchByteRangeOnce(
                                    currentUrl,
                                    ua,
                                    cookies,
                                    "bytes=$tailStart-$tailEnd",
                                    tailLen + 4096
                                )
                                // Guard against pre-allocated trailing zero padding after layout.recordCount
                                if (tailBytes != null && tailBytes.size >= layout.recordLength &&
                                    layout.recordCount > 0L && layout.recordCount < physicalMax.toLong()
                                ) {
                                    val lastRecCount = minOf(tailBytes.size, tailLen) / layout.recordLength
                                    if (lastRecCount > 0) {
                                        val lastFlag = tailBytes[(lastRecCount - 1) * layout.recordLength]
                                        if (lastFlag != 0x20.toByte() && lastFlag != 0x2A.toByte()) {
                                            val headerTotal = layout.recordCount
                                            val keepFromHeader = minOf(headerTotal, effectiveKeepRecords.toLong()).toInt()
                                            val skipFromHeader = maxOf(0L, headerTotal - keepFromHeader.toLong())
                                            val hTailStart = layout.startOffset.toLong() + skipFromHeader * layout.recordLength.toLong()
                                            val hTailLen = keepFromHeader * layout.recordLength
                                            val hTailBytes = fetchByteRangeOnce(
                                                currentUrl,
                                                ua,
                                                cookies,
                                                "bytes=$hTailStart-${hTailStart + hTailLen.toLong() - 1L}",
                                                hTailLen + 4096
                                            )
                                            if (hTailBytes != null && hTailBytes.size >= layout.recordLength) {
                                                tailBytes = hTailBytes
                                            }
                                        }
                                    }
                                }
                                if (tailBytes != null && tailBytes.size >= layout.recordLength) {
                                    val finalBytes = assembleTrimmedDbf(
                                        headBytes,
                                        layout.startOffset,
                                        tailBytes,
                                        minOf(tailBytes.size, tailLen),
                                        layout.recordLength
                                    )
                                    return Base64.encodeToString(finalBytes, Base64.NO_WRAP)
                                }
                            }
                        }

                        // If total file fits inside the first 64 KB chunk, return it directly
                        if (totalFileSize > 0L && totalFileSize <= headBytes.size.toLong()) {
                            return Base64.encodeToString(headBytes, Base64.NO_WRAP)
                        }

                        // Otherwise fetch the remaining bytes (fits within maxAndroidTailBytes for DBFs)
                        val endByte = if (totalFileSize > 0L) minOf(totalFileSize - 1L, 25L * 1024L * 1024L) else 25L * 1024L * 1024L
                        val restBytes = fetchByteRangeOnce(
                            currentUrl,
                            ua,
                            cookies,
                            "bytes=${headBytes.size}-$endByte",
                            25 * 1024 * 1024
                        )
                        if (restBytes != null) {
                            val combined = ByteArray(headBytes.size + restBytes.size)
                            System.arraycopy(headBytes, 0, combined, 0, headBytes.size)
                            System.arraycopy(restBytes, 0, combined, headBytes.size, restBytes.size)
                            return Base64.encodeToString(combined, Base64.NO_WRAP)
                        }

                        // If second range request was rejected by a single-use URL, retry without Range through the ring buffer
                        disableInitialRange = true
                        currentUrl = urlString
                        redirects++
                        continue
                    }

                    if (status in 200..299) {
                        val bytes = conn.inputStream.use { readStreamWithDbfTailRingBuffer(it, maxKeepRecords) }
                        conn.disconnect()

                        // Check if Google Drive returned an HTML virus-scan warning page with download-form & uuid
                        if (bytes.size >= 16) {
                            val headLen = minOf(bytes.size, 1024)
                            val headStr = String(bytes, 0, headLen, Charsets.UTF_8).trimStart()
                            if (headStr.startsWith("<!DOCTYPE", ignoreCase = true) ||
                                headStr.startsWith("<html", ignoreCase = true) ||
                                headStr.contains("download-form", ignoreCase = true)
                            ) {
                                val fullHtml = String(bytes, Charsets.UTF_8)
                                val confirmedUrl = extractDriveConfirmUrlFromHtml(fullHtml)
                                if (!confirmedUrl.isNullOrEmpty() && confirmedUrl != currentUrl) {
                                    currentUrl = confirmedUrl
                                    redirects++
                                    continue
                                }
                            }
                        }

                        return Base64.encodeToString(bytes, Base64.NO_WRAP)
                    }
                    conn.disconnect()
                    break
                }
                ""
            } catch (t: Throwable) {
                t.printStackTrace()
                ""
            }
        }

        @JavascriptInterface
        fun forceShowSoftKeyboard(): Boolean {
            runOnUiThread {
                try {
                    val activeWebView = bridge?.webView
                    if (activeWebView != null) {
                        activeWebView.isFocusable = true
                        activeWebView.isFocusableInTouchMode = true
                        activeWebView.requestFocus()
                        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? android.view.inputmethod.InputMethodManager
                        if (imm != null) {
                            val shown = imm.showSoftInput(
                                activeWebView,
                                android.view.inputmethod.InputMethodManager.SHOW_FORCED
                            )
                            if (!shown) {
                                @Suppress("DEPRECATION")
                                imm.toggleSoftInput(
                                    android.view.inputmethod.InputMethodManager.SHOW_FORCED,
                                    android.view.inputmethod.InputMethodManager.HIDE_IMPLICIT_ONLY
                                )
                            }
                        }
                    }
                } catch (e: Exception) {
                    e.printStackTrace()
                }
            }
            return true
        }

        @JavascriptInterface
        fun openPhysicalKeyboardSettings(): Boolean {
            runOnUiThread {
                try {
                    val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                        Intent(android.provider.Settings.ACTION_HARD_KEYBOARD_SETTINGS)
                    } else {
                        Intent(android.provider.Settings.ACTION_INPUT_METHOD_SETTINGS)
                    }
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    startActivity(intent)
                } catch (_: Exception) {
                    try {
                        val fallback = Intent(android.provider.Settings.ACTION_INPUT_METHOD_SETTINGS).apply {
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        startActivity(fallback)
                    } catch (_: Exception) {
                    }
                }
            }
            return true
        }

        @JavascriptInterface
        fun getInstalledAppVersionInfo(): String {
            return try {
                val pInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    packageManager.getPackageInfo(
                        packageName,
                        android.content.pm.PackageManager.PackageInfoFlags.of(0)
                    )
                } else {
                    @Suppress("DEPRECATION")
                    packageManager.getPackageInfo(packageName, 0)
                }
                val vCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    pInfo.longVersionCode
                } else {
                    @Suppress("DEPRECATION")
                    pInfo.versionCode.toLong()
                }
                org.json.JSONObject().apply {
                    put("versionName", pInfo.versionName ?: "")
                    put("versionCode", vCode)
                    put("packageId", packageName)
                }.toString()
            } catch (_: Exception) {
                "{}"
            }
        }

        @JavascriptInterface
        fun canRequestPackageInstalls(): Boolean {
            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                try {
                    packageManager.canRequestPackageInstalls()
                } catch (_: Exception) {
                    false
                }
            } else {
                true
            }
        }

        @JavascriptInterface
        fun openInstallUnknownAppsSettings(): Boolean {
            runOnUiThread {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        val intent = Intent(
                            android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            android.net.Uri.parse("package:$packageName")
                        ).apply {
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        startActivity(intent)
                    }
                } catch (e: Exception) {
                    e.printStackTrace()
                }
            }
            return true
        }

        @JavascriptInterface
        fun installPendingApk(): Boolean {
            val updatesDir = File(cacheDir, "updates")
            val targetFile = pendingInstallApkPath?.let { File(it) }?.takeIf { it.exists() && it.length() > 0L }
                ?: updatesDir.listFiles()?.filter { it.isFile && it.name.endsWith(".apk", ignoreCase = true) }
                    ?.maxByOrNull { it.lastModified() }
            if (targetFile == null || !targetFile.exists()) {
                return false
            }
            runOnUiThread {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
                    pendingInstallApkPath = targetFile.absolutePath
                    emitUpdateProgressToJs(
                        phase = "permission_required",
                        progress = 100,
                        downloadedBytes = targetFile.length(),
                        totalBytes = targetFile.length(),
                        message = "Enable \"Allow from this source\" for ScanCount in Android Settings to finish installing."
                    )
                    openInstallUnknownAppsSettings()
                } else {
                    pendingInstallApkPath = null
                    launchApkInstaller(targetFile)
                }
            }
            return true
        }

        @JavascriptInterface
        fun openExternalUrl(url: String?): Boolean {
            if (url.isNullOrBlank()) return false
            val parsed = try {
                java.net.URL(url.trim())
            } catch (_: Exception) {
                return false
            }
            if (parsed.protocol.lowercase() != "https" || !isAllowedGithubDownloadHost(parsed.host)) {
                return false
            }
            runOnUiThread {
                try {
                    val intent = Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url.trim())).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    startActivity(intent)
                } catch (e: Exception) {
                    e.printStackTrace()
                }
            }
            return true
        }

        @JavascriptInterface
        fun downloadAndInstallApk(
            apkUrl: String,
            fileName: String?,
            expectedSha256: String?
        ): Boolean {
            if (isApkDownloadRunning) {
                return false
            }

            val trimmedUrl = apkUrl.trim()
            val initialParsed = try {
                java.net.URL(trimmedUrl)
            } catch (_: Exception) {
                emitUpdateProgressToJs("error", 0, 0L, 0L, "Invalid GitHub APK download URL.")
                return false
            }
            if (initialParsed.protocol.lowercase() != "https" || !isAllowedGithubDownloadHost(initialParsed.host)) {
                emitUpdateProgressToJs("error", 0, 0L, 0L, "Blocked download from non-GitHub host.")
                return false
            }

            isApkDownloadRunning = true
            val safeName = (fileName ?: "ScanCount-update.apk")
                .replace(Regex("[^A-Za-z0-9._-]"), "_")
                .let { if (it.endsWith(".apk", ignoreCase = true)) it else "$it.apk" }
            val normalizedExpectedSha = (expectedSha256 ?: "").trim().lowercase()

            Thread {
                var outFile: File? = null
                try {
                    emitUpdateProgressToJs("downloading", 0, 0L, 0L, "Connecting to GitHub Releases...")

                    var currentUrl = trimmedUrl
                    var connection: java.net.HttpURLConnection? = null
                    for (hop in 0 until 8) {
                        val parsedHop = java.net.URL(currentUrl)
                        if (parsedHop.protocol.lowercase() != "https" || !isAllowedGithubDownloadHost(parsedHop.host)) {
                            throw SecurityException("Redirected to non-GitHub host: ${parsedHop.host}")
                        }
                        val conn = (parsedHop.openConnection() as java.net.HttpURLConnection).apply {
                            instanceFollowRedirects = false
                            connectTimeout = 20000
                            readTimeout = 60000
                            requestMethod = "GET"
                            setRequestProperty("User-Agent", "ScanCount-Android-Updater")
                            setRequestProperty("Accept", "application/octet-stream, */*")
                        }
                        val status = conn.responseCode
                        if (status in 300..399) {
                            val loc = conn.getHeaderField("Location")
                            conn.disconnect()
                            if (loc.isNullOrBlank()) {
                                throw java.io.IOException("Redirect missing Location header.")
                            }
                            currentUrl = java.net.URL(parsedHop, loc).toString()
                            continue
                        }
                        if (status !in 200..299) {
                            conn.disconnect()
                            throw java.io.IOException("GitHub returned HTTP $status while downloading APK.")
                        }
                        connection = conn
                        break
                    }

                    val activeConn = connection ?: throw java.io.IOException("Too many redirects while downloading APK.")
                    val totalBytes = activeConn.contentLengthLong.coerceAtLeast(0L)

                    val updatesDir = File(cacheDir, "updates")
                    if (!updatesDir.exists()) {
                        updatesDir.mkdirs()
                    } else {
                        updatesDir.listFiles()?.forEach { old ->
                            if (old.isFile && old.name.endsWith(".apk", ignoreCase = true)) {
                                old.delete()
                            }
                        }
                    }

                    val targetFile = File(updatesDir, safeName)
                    outFile = targetFile
                    val digest = java.security.MessageDigest.getInstance("SHA-256")
                    val headerMagic = ByteArray(2)
                    var headerRead = 0
                    var downloadedBytes = 0L
                    var lastEmitTime = 0L
                    var lastEmitPct = -1

                    activeConn.inputStream.use { input ->
                        FileOutputStream(targetFile).use { fos ->
                            val buf = ByteArray(32768)
                            while (true) {
                                val n = input.read(buf)
                                if (n <= 0) break
                                if (headerRead < 2) {
                                    val copyLen = minOf(2 - headerRead, n)
                                    System.arraycopy(buf, 0, headerMagic, headerRead, copyLen)
                                    headerRead += copyLen
                                }
                                fos.write(buf, 0, n)
                                digest.update(buf, 0, n)
                                downloadedBytes += n

                                val now = System.currentTimeMillis()
                                val pct = if (totalBytes > 0L) {
                                    ((downloadedBytes * 100L) / totalBytes).toInt().coerceIn(0, 100)
                                } else {
                                    0
                                }
                                if (now - lastEmitTime >= 150L || (totalBytes > 0L && pct != lastEmitPct && pct % 2 == 0)) {
                                    lastEmitTime = now
                                    lastEmitPct = pct
                                    emitUpdateProgressToJs(
                                        phase = "downloading",
                                        progress = pct,
                                        downloadedBytes = downloadedBytes,
                                        totalBytes = totalBytes,
                                        message = if (totalBytes > 0L) "Downloading update ($pct%)..." else "Downloading update..."
                                    )
                                }
                            }
                            fos.flush()
                        }
                    }
                    activeConn.disconnect()

                    if (downloadedBytes < 1024L || headerRead < 2 || headerMagic[0] != 0x50.toByte() || headerMagic[1] != 0x4B.toByte()) {
                        targetFile.delete()
                        throw java.io.IOException("Downloaded file is not a valid Android APK package.")
                    }

                    emitUpdateProgressToJs(
                        phase = "verifying",
                        progress = 100,
                        downloadedBytes = downloadedBytes,
                        totalBytes = maxOf(totalBytes, downloadedBytes),
                        message = "Verifying APK integrity..."
                    )

                    var shaVerified: Boolean? = null
                    if (normalizedExpectedSha.length == 64 && Regex("^[0-9a-f]{64}$").matches(normalizedExpectedSha)) {
                        val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
                        if (actualSha != normalizedExpectedSha) {
                            targetFile.delete()
                            throw SecurityException("APK SHA-256 checksum mismatch. Download aborted for safety.")
                        }
                        shaVerified = true
                    }

                    runOnUiThread {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
                            pendingInstallApkPath = targetFile.absolutePath
                            emitUpdateProgressToJs(
                                phase = "permission_required",
                                progress = 100,
                                downloadedBytes = downloadedBytes,
                                totalBytes = maxOf(totalBytes, downloadedBytes),
                                message = "Allow ScanCount to install unknown apps in Android Settings. Installation will resume automatically when you return.",
                                sha256Verified = shaVerified
                            )
                            openInstallUnknownAppsSettings()
                        } else {
                            pendingInstallApkPath = targetFile.absolutePath
                            emitUpdateProgressToJs(
                                phase = "installing",
                                progress = 100,
                                downloadedBytes = downloadedBytes,
                                totalBytes = maxOf(totalBytes, downloadedBytes),
                                message = "Update downloaded. Opening Android installer...",
                                sha256Verified = shaVerified
                            )
                            launchApkInstaller(targetFile)
                        }
                    }
                } catch (t: Throwable) {
                    t.printStackTrace()
                    try {
                        outFile?.delete()
                    } catch (_: Exception) {
                    }
                    emitUpdateProgressToJs(
                        phase = "error",
                        progress = 0,
                        downloadedBytes = 0L,
                        totalBytes = 0L,
                        message = t.message ?: "Failed to download APK update from GitHub."
                    )
                } finally {
                    isApkDownloadRunning = false
                }
            }.start()

            return true
        }
    }
}
