import Foundation
import AVFoundation
import React

@objc(OpenSpeakAudioModule)
final class OpenSpeakAudioModule: RCTEventEmitter {
  private let audioQueue = DispatchQueue(label: "com.openspeak.audio.queue", qos: .userInteractive)
  private let listenerLock = NSLock()

  private var engine: AVAudioEngine?
  private var playerNode: AVAudioPlayerNode?
  private var playbackFormat: AVAudioFormat?

  private var isRunning = false
  private var isMuted = false
  private var _hasListeners = false
  private var pcmAccumulator = Data()
  private var pendingPlaybackBuffers = 0
  private var loggedFirstChunk = false

  // Continuous linear resampler state (input hardware sample rate -> 24,000 Hz mono Int16)
  private var resampleCursor: Double = 0
  private var lastInputSample: Float = 0

  // 24 kHz mono Int16 PCM -> 48,000 bytes/sec -> ~100ms chunks = 4,800 bytes
  private let targetSampleRate: Double = 24_000
  private let targetChunkBytes = 4_800

  private var hasListeners: Bool {
    get {
      listenerLock.lock()
      defer { listenerLock.unlock() }
      return _hasListeners
    }
    set {
      listenerLock.lock()
      _hasListeners = newValue
      listenerLock.unlock()
    }
  }

  override static func requiresMainQueueSetup() -> Bool {
    false
  }

  override func supportedEvents() -> [String]! {
    [
      "onAudioChunk",
      "onPlaybackLevel",
      "onAudioError"
    ]
  }

  override func startObserving() {
    hasListeners = true
  }

  override func stopObserving() {
    hasListeners = false
  }

  @objc(requestPermission:rejecter:)
  func requestPermission(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    #if os(macOS)
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized:
      resolve(true)
    case .notDetermined:
      AVCaptureDevice.requestAccess(for: .audio) { granted in
        resolve(granted)
      }
    case .denied, .restricted:
      resolve(false)
    @unknown default:
      resolve(false)
    }
    #elseif os(iOS)
    AVAudioSession.sharedInstance().requestRecordPermission { granted in
      resolve(granted)
    }
    #endif
  }

  @objc(startAudioSession:resolver:rejecter:)
  func startAudioSession(
    _ startMuted: Bool,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    audioQueue.async { [weak self] in
      guard let self = self else {
        reject("DEALLOCATED", "Audio module was deallocated", nil)
        return
      }

      self.teardownEngineLocked()
      self.isMuted = startMuted
      self.pcmAccumulator.removeAll(keepingCapacity: true)
      self.pendingPlaybackBuffers = 0
      self.resampleCursor = 0
      self.lastInputSample = 0
      self.loggedFirstChunk = false

      do {
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(
          .playAndRecord,
          mode: .voiceChat,
          options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP]
        )
        try session.setPreferredSampleRate(self.targetSampleRate)
        try session.setPreferredIOBufferDuration(0.02)
        try session.setActive(true)
        #endif

        let engine = AVAudioEngine()
        let player = AVAudioPlayerNode()

        let inputNode = engine.inputNode
        #if os(iOS)
        do {
          try inputNode.setVoiceProcessingEnabled(true)
        } catch {
          // Continue gracefully if voice processing is unsupported on this device.
        }
        #endif

        guard
          let playbackFmt = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: self.targetSampleRate,
            channels: 1,
            interleaved: false
          )
        else {
          reject("FORMAT_ERROR", "Failed to initialize 24kHz playback audio format", nil)
          return
        }

        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: playbackFmt)

        let hwFormat = inputNode.inputFormat(forBus: 0)
        let tapFormat = hwFormat.sampleRate > 0 && hwFormat.channelCount > 0
          ? hwFormat
          : inputNode.outputFormat(forBus: 0)

        guard tapFormat.sampleRate > 0, tapFormat.channelCount > 0 else {
          reject("NO_INPUT_DEVICE", "No active microphone input device was found.", nil)
          return
        }

        self.engine = engine
        self.playerNode = player
        self.playbackFormat = playbackFmt

        // Pass nil format so CoreAudio delivers the live hardware format without silent mismatches.
        // Extract & copy PCM samples synchronously inside the tap callback before CoreAudio reuses the buffer.
        let tapBufferSize = AVAudioFrameCount(max(512, Int(tapFormat.sampleRate * 0.04)))
        inputNode.installTap(onBus: 0, bufferSize: tapBufferSize, format: nil) { [weak self] buffer, _ in
          guard let self = self else { return }
          guard let copied = Self.extractMonoFloat32(from: buffer) else { return }
          let sampleRate = buffer.format.sampleRate
          self.audioQueue.async { [weak self] in
            self?.processMonoSamplesLocked(copied, inputSampleRate: sampleRate)
          }
        }

        engine.prepare()
        try engine.start()
        self.isRunning = true

        NSLog(
          "[OpenSpeakAudio] Started capture: sampleRate=%.0f channels=%u commonFormat=%ld",
          tapFormat.sampleRate,
          tapFormat.channelCount,
          tapFormat.commonFormat.rawValue
        )

        resolve([
          "sampleRate": self.targetSampleRate,
          "inputHardwareSampleRate": tapFormat.sampleRate,
          "voiceProcessingEnabled": inputNode.isVoiceProcessingEnabled
        ])
      } catch {
        self.teardownEngineLocked()
        reject("AUDIO_START_ERROR", "Failed to start audio engine: \(error.localizedDescription)", error)
      }
    }
  }

  @objc(stopAudioSession:rejecter:)
  func stopAudioSession(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    audioQueue.async { [weak self] in
      self?.teardownEngineLocked()
      #if os(iOS)
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
      #endif
      resolve(true)
    }
  }

  @objc(setMuted:)
  func setMuted(_ muted: Bool) {
    audioQueue.async { [weak self] in
      guard let self = self else { return }
      self.isMuted = muted
      if muted {
        self.pcmAccumulator.removeAll(keepingCapacity: true)
      }
    }
  }

  @objc(enqueueAudio:)
  func enqueueAudio(_ base64Pcm: String) {
    audioQueue.async { [weak self] in
      guard
        let self = self,
        self.isRunning,
        let player = self.playerNode,
        let format = self.playbackFormat,
        let rawData = Data(base64Encoded: base64Pcm)
      else {
        return
      }

      let sampleCount = rawData.count / MemoryLayout<Int16>.size
      guard sampleCount > 0 else { return }

      guard let pcmBuffer = AVAudioPCMBuffer(
        pcmFormat: format,
        frameCapacity: AVAudioFrameCount(sampleCount)
      ) else {
        return
      }
      pcmBuffer.frameLength = AVAudioFrameCount(sampleCount)

      guard let floatChannelData = pcmBuffer.floatChannelData?[0] else { return }

      var sumSquares: Double = 0
      rawData.withUnsafeBytes { rawBuffer in
        let int16Ptr = rawBuffer.bindMemory(to: Int16.self)
        for i in 0..<sampleCount {
          let sample = Float(Int16(littleEndian: int16Ptr[i])) / 32768.0
          floatChannelData[i] = sample
          sumSquares += Double(sample * sample)
        }
      }

      let rms = sqrt(sumSquares / Double(sampleCount))
      let level = min(1.0, sqrt(rms) * 2.1)

      self.pendingPlaybackBuffers += 1
      self.emitPlaybackLevel(level: level, playing: true)

      player.scheduleBuffer(pcmBuffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
        self?.audioQueue.async {
          guard let self = self else { return }
          self.pendingPlaybackBuffers = max(0, self.pendingPlaybackBuffers - 1)
          if self.pendingPlaybackBuffers == 0 {
            self.emitPlaybackLevel(level: 0.0, playing: false)
          }
        }
      }

      if !player.isPlaying {
        player.play()
      }
    }
  }

  @objc(stopPlayback)
  func stopPlayback() {
    audioQueue.async { [weak self] in
      guard let self = self else { return }
      self.playerNode?.stop()
      self.pendingPlaybackBuffers = 0
      self.emitPlaybackLevel(level: 0.0, playing: false)
    }
  }

  /// Synchronously copies & downmixes CoreAudio's tap buffer to mono Float32 before CoreAudio reuses it.
  private static func extractMonoFloat32(from buffer: AVAudioPCMBuffer) -> [Float]? {
    let frameLength = Int(buffer.frameLength)
    guard frameLength > 0 else { return nil }

    let channels = max(1, Int(buffer.format.channelCount))
    let isInterleaved = buffer.format.isInterleaved
    var mono = [Float](repeating: 0, count: frameLength)

    switch buffer.format.commonFormat {
    case .pcmFormatFloat32:
      guard let channelData = buffer.floatChannelData else { return nil }
      if isInterleaved {
        let ptr = channelData[0]
        let invCh = 1.0 / Float(channels)
        for i in 0..<frameLength {
          var sum: Float = 0
          let base = i * channels
          for ch in 0..<channels {
            sum += ptr[base + ch]
          }
          mono[i] = sum * invCh
        }
      } else if channels == 1 {
        let ptr = channelData[0]
        for i in 0..<frameLength {
          mono[i] = ptr[i]
        }
      } else {
        let invCh = 1.0 / Float(channels)
        for ch in 0..<channels {
          let ptr = channelData[ch]
          for i in 0..<frameLength {
            mono[i] += ptr[i] * invCh
          }
        }
      }
      return mono

    case .pcmFormatInt16:
      guard let channelData = buffer.int16ChannelData else { return nil }
      let scale: Float = 1.0 / 32768.0
      if isInterleaved {
        let ptr = channelData[0]
        let invCh = scale / Float(channels)
        for i in 0..<frameLength {
          var sum: Float = 0
          let base = i * channels
          for ch in 0..<channels {
            sum += Float(ptr[base + ch])
          }
          mono[i] = sum * invCh
        }
      } else {
        let invCh = scale / Float(channels)
        for ch in 0..<channels {
          let ptr = channelData[ch]
          for i in 0..<frameLength {
            mono[i] += Float(ptr[i]) * invCh
          }
        }
      }
      return mono

    default:
      return nil
    }
  }

  private func processMonoSamplesLocked(_ samples: [Float], inputSampleRate: Double) {
    guard isRunning, !isMuted, !samples.isEmpty, inputSampleRate > 0 else {
      return
    }

    let step = inputSampleRate / targetSampleRate
    let count = samples.count
    var outInt16 = [Int16]()
    outInt16.reserveCapacity(Int(Double(count) / step) + 4)

    var pos = resampleCursor
    while pos < Double(count) {
      let idx = Int(floor(pos))
      let frac = Float(pos - Double(idx))
      let s0: Float = idx < 0 ? lastInputSample : samples[idx]
      let s1: Float = (idx + 1) < count ? samples[idx + 1] : samples[count - 1]
      let interp = s0 + (s1 - s0) * frac
      let clamped = max(-1.0 as Float, min(1.0 as Float, interp))
      let intSample = Int16(clamped * 32767.0).littleEndian
      outInt16.append(intSample)
      pos += step
    }

    resampleCursor = pos - Double(count)
    lastInputSample = samples[count - 1]

    guard !outInt16.isEmpty else { return }
    outInt16.withUnsafeBufferPointer { ptr in
      self.pcmAccumulator.append(ptr)
    }

    while pcmAccumulator.count >= targetChunkBytes {
      let chunk = pcmAccumulator.prefix(targetChunkBytes)
      pcmAccumulator.removeFirst(targetChunkBytes)

      let level = computeInt16Level(data: chunk)
      if !loggedFirstChunk {
        loggedFirstChunk = true
        NSLog("[OpenSpeakAudio] First 24kHz chunk emitted: bytes=%d level=%.3f hasListeners=%d", chunk.count, level, hasListeners ? 1 : 0)
      }
      let base64 = chunk.base64EncodedString()
      if hasListeners {
        sendEvent(withName: "onAudioChunk", body: [
          "base64": base64,
          "level": level
        ])
      }
    }
  }

  private func computeInt16Level(data: Data) -> Double {
    let sampleCount = data.count / MemoryLayout<Int16>.size
    guard sampleCount > 0 else { return 0 }
    var sumSquares: Double = 0
    data.withUnsafeBytes { rawBuffer in
      let samples = rawBuffer.bindMemory(to: Int16.self)
      for i in 0..<sampleCount {
        let normalized = Double(Int16(littleEndian: samples[i])) / 32768.0
        sumSquares += normalized * normalized
      }
    }
    let rms = sqrt(sumSquares / Double(sampleCount))
    return min(1.0, sqrt(rms) * 2.4)
  }

  private func emitPlaybackLevel(level: Double, playing: Bool) {
    guard hasListeners else { return }
    sendEvent(withName: "onPlaybackLevel", body: [
      "level": level,
      "playing": playing
    ])
  }

  private func emitError(code: String, message: String) {
    guard hasListeners else { return }
    sendEvent(withName: "onAudioError", body: [
      "code": code,
      "message": message
    ])
  }

  private func teardownEngineLocked() {
    isRunning = false
    if let engine = engine {
      engine.inputNode.removeTap(onBus: 0)
      playerNode?.stop()
      engine.stop()
      engine.reset()
    }
    engine = nil
    playerNode = nil
    playbackFormat = nil
    pcmAccumulator.removeAll(keepingCapacity: false)
    pendingPlaybackBuffers = 0
    resampleCursor = 0
    lastInputSample = 0
  }
}
