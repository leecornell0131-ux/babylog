package kr.babylog.app

import android.util.AtomicFile
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.util.concurrent.Executors

internal object RecordRecovery {
    private val executor = Executors.newSingleThreadExecutor()

    fun handle(root: File, message: JSONObject, complete: (String) -> Unit) {
        executor.execute {
            val reply = try {
                request(root, message.optString("op"), message.optString("data"))
            } catch (_: Exception) {
                JSONObject().put("ok", false)
            }
            complete(reply.put("id", message.optInt("id")).toString())
        }
    }

    private fun request(root: File, operation: String, data: String): JSONObject {
        val directory = File(root, "BabyNoteRecovery")
        val latest = AtomicFile(File(directory, "latest.json"))
        val previous = AtomicFile(File(directory, "previous.json"))
        if (operation == "read") {
            var damaged = false
            for (file in listOf(latest, previous)) {
                try {
                    val text = file.readFully().toString(Charsets.UTF_8)
                    if (valid(text)) return JSONObject().put("ok", true).put("data", text)
                    damaged = true
                } catch (_: FileNotFoundException) {
                    damaged = damaged || file.baseFile.exists()
                } catch (_: Exception) {
                    damaged = true
                }
            }
            return JSONObject().put("ok", !damaged)
        }
        if ((operation != "save" && operation != "reset") || !valid(data)) {
            return JSONObject().put("ok", false)
        }
        check(directory.isDirectory || directory.mkdirs())
        if (operation == "reset") {
            write(previous, data.toByteArray(Charsets.UTF_8))
        } else {
            val old = runCatching { latest.readFully() }.getOrNull()
            if (old != null && valid(old.toString(Charsets.UTF_8))) write(previous, old)
        }
        write(latest, data.toByteArray(Charsets.UTF_8))
        return JSONObject().put("ok", true)
    }

    private fun write(file: AtomicFile, data: ByteArray) {
        val stream = file.startWrite()
        try {
            stream.write(data)
            file.finishWrite(stream)
        } catch (error: Exception) {
            file.failWrite(stream)
            throw error
        }
    }

    private fun valid(text: String): Boolean = runCatching {
        val envelope = JSONObject(text)
        val state = envelope.getJSONObject("state")
        val events = state.getJSONArray("events")
        envelope.getInt("version") == 1 && envelope.get("savedAt") is Number &&
            state.optBoolean("onboarded") && !state.optBoolean("sample") && state.optJSONObject("baby") != null &&
            (0 until events.length()).all { events.optJSONObject(it) != null }
    }.getOrDefault(false)
}
