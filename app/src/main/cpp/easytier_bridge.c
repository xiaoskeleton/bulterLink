#include <jni.h>
#include <stddef.h>
#include <stdint.h>

extern int32_t run_network_instance(const char *configuration);
extern int32_t retain_network_instance(const char *const *names, size_t length);

JNIEXPORT jint JNICALL
Java_com_easytier_jni_EasyTierJNI_runNetworkInstance(
    JNIEnv *env, jclass unused_class, jbyteArray configuration) {
    if (configuration == NULL) return -1;
    jsize length = (*env)->GetArrayLength(env, configuration);
    if (length <= 0 || length > 16000) return -1;
    char buffer[16001];
    (*env)->GetByteArrayRegion(env, configuration, 0, length, (jbyte *) buffer);
    if ((*env)->ExceptionCheck(env)) return -1;
    buffer[length] = '\0';
    return run_network_instance(buffer);
}

JNIEXPORT jint JNICALL
Java_com_easytier_jni_EasyTierJNI_stopNetworkInstance(
    JNIEnv *unused_env, jclass unused_class) {
    return retain_network_instance(NULL, 0);
}
