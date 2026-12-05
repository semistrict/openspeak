import Foundation
import Security
import React

@objc(OpenSpeakStorageModule)
final class OpenSpeakStorageModule: NSObject {
  private let service = "com.openspeak.app"
  private let ioQueue = DispatchQueue(label: "com.openspeak.storage.queue", qos: .utility)

  @objc static func requiresMainQueueSetup() -> Bool {
    false
  }

  @objc(getSecret:resolver:rejecter:)
  func getSecret(
    _ key: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    ioQueue.async { [service] in
      let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: service,
        kSecAttrAccount as String: key,
        kSecReturnData as String: true,
        kSecMatchLimit as String: kSecMatchLimitOne
      ]

      var result: AnyObject?
      let status = SecItemCopyMatching(query as CFDictionary, &result)

      if status == errSecItemNotFound {
        resolve(nil)
      } else if status == errSecSuccess, let data = result as? Data, let str = String(data: data, encoding: .utf8) {
        resolve(str)
      } else {
        // Fall back gracefully if keychain access is unavailable in unsigned test builds
        resolve(UserDefaults.standard.string(forKey: "openspeak.secret.\(key)"))
      }
    }
  }

  @objc(setSecret:value:resolver:rejecter:)
  func setSecret(
    _ key: String,
    value: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    ioQueue.async { [service] in
      guard let data = value.data(using: .utf8) else {
        reject("ENCODING_ERROR", "Unable to encode secret as UTF-8", nil)
        return
      }

      let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: service,
        kSecAttrAccount as String: key
      ]

      let attributes: [String: Any] = [
        kSecValueData as String: data,
        kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      ]

      let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
      if status == errSecItemNotFound {
        var newItem = query
        newItem[kSecValueData as String] = data
        newItem[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let addStatus = SecItemAdd(newItem as CFDictionary, nil)
        if addStatus != errSecSuccess {
          UserDefaults.standard.set(value, forKey: "openspeak.secret.\(key)")
        }
      } else if status != errSecSuccess {
        UserDefaults.standard.set(value, forKey: "openspeak.secret.\(key)")
      }
      resolve(true)
    }
  }

  @objc(deleteSecret:resolver:rejecter:)
  func deleteSecret(
    _ key: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    ioQueue.async { [service] in
      let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: service,
        kSecAttrAccount as String: key
      ]
      SecItemDelete(query as CFDictionary)
      UserDefaults.standard.removeObject(forKey: "openspeak.secret.\(key)")
      resolve(true)
    }
  }

  @objc(readJson:resolver:rejecter:)
  func readJson(
    _ filename: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    ioQueue.async {
      do {
        let url = try self.storageFileURL(filename: filename)
        guard FileManager.default.fileExists(atPath: url.path) else {
          resolve(nil)
          return
        }
        let text = try String(contentsOf: url, encoding: .utf8)
        resolve(text)
      } catch {
        reject("STORAGE_READ_ERROR", error.localizedDescription, error)
      }
    }
  }

  @objc(writeJson:content:resolver:rejecter:)
  func writeJson(
    _ filename: String,
    content: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    ioQueue.async {
      do {
        let url = try self.storageFileURL(filename: filename)
        try content.write(to: url, atomically: true, encoding: .utf8)
        resolve(true)
      } catch {
        reject("STORAGE_WRITE_ERROR", error.localizedDescription, error)
      }
    }
  }

  private func storageFileURL(filename: String) throws -> URL {
    let sanitized = filename.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "..", with: "_")
    let appSupport = try FileManager.default.url(
      for: .applicationSupportDirectory,
      in: .userDomainMask,
      appropriateFor: nil,
      create: true
    )
    let dir = appSupport.appendingPathComponent("OpenSpeak", isDirectory: true)
    if !FileManager.default.fileExists(atPath: dir.path) {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    return dir.appendingPathComponent(sanitized)
  }
}
