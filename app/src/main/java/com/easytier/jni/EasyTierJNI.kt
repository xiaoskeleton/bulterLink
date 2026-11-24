package com.easytier.jni

internal object EasyTierJNI {
    val available by lazy {
        try {
            System.loadLibrary("easytier_ffi")
            System.loadLibrary("easytier_android_jni")
            true
        } catch (_: UnsatisfiedLinkError) { false }
    }
    @JvmStatic external fun runNetworkInstance(config: String): Int
    @JvmStatic external fun retainNetworkInstance(names: Array<String>): Int
}
