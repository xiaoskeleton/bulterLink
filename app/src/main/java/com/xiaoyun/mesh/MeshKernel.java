package com.xiaoyun.mesh;

import org.mozilla.javascript.Context;
import org.mozilla.javascript.Function;
import org.mozilla.javascript.Scriptable;
import org.mozilla.javascript.ScriptableObject;

/** Runs the same portable mesh rules as the desktop and iPhone nodes. */
final class MeshKernel {
    private final Scriptable scope;
    private final Function invoke;
    private final Function createGate;
    private final Function pushFrame;
    private final Function invokeAssist;
    private final Function invokeWiki;

    MeshKernel(String meshSource, String videoSource, String assistSource) {
        this(meshSource, videoSource, assistSource, "");
    }

    MeshKernel(String meshSource, String videoSource, String assistSource, String wikiSource) {
        Context context = enter();
        try {
            scope = context.initSafeStandardObjects();
            context.evaluateString(scope, meshSource, "core/mesh-rules.js", 1, null);
            invoke = (Function) context.evaluateString(scope,
                "(function (rule, args) { return JSON.stringify(MeshRules[rule].apply(null, JSON.parse(args))); })",
                "mesh-kernel-adapter", 1, null);
            context.evaluateString(scope, videoSource, "core/video-clip-gate.js", 1, null);
            context.evaluateString(scope, assistSource, "core/household-assist.js", 1, null);
            invokeAssist = function(context,
                "(function (rule, args) { return JSON.stringify(HouseholdAssist[rule].apply(null, JSON.parse(args))); })");
            context.evaluateString(scope, wikiSource, "core/wiki-policy.js", 1, null);
            invokeWiki = function(context,
                "(function (rule, args) { return JSON.stringify(WikiPolicy[rule].apply(null, JSON.parse(args))); })");
            createGate = function(context, "(function () { return new VideoClipGate(); })");
            pushFrame = function(context,
                "(function (gate, args) { return JSON.stringify(gate.push.apply(gate, JSON.parse(args))); })");
        } finally {
            Context.exit();
        }
    }

    synchronized String night(String source, String operation, String args) {
        Context context = enter();
        try {
            if (!ScriptableObject.hasProperty(scope, "NightMode")) {
                context.evaluateString(scope, source, "core/night-mode.js", 1, null);
                context.evaluateString(scope, "var nightController = new NightMode.Controller();", "night-controller", 1, null);
            }
            Function function = function(context, "(function(op,args){var a=JSON.parse(args);return JSON.stringify(op==='step'?nightController.step.apply(nightController,a):NightMode[op].apply(NightMode,a));})");
            return Context.toString(function.call(context, scope, scope, new Object[]{operation,args}));
        } finally { Context.exit(); }
    }

    synchronized String devicePresentation(String source, String operation, String args) {
        Context context = enter();
        try {
            if (!ScriptableObject.hasProperty(scope, "DevicePresentation")) {
                context.evaluateString(scope, source, "core/device-presentation.js", 1, null);
            }
            Function call = function(context, "(function(op,args){return JSON.stringify(DevicePresentation[op].apply(null,JSON.parse(args)));})");
            return Context.toString(call.call(context, scope, scope, new Object[]{operation,args}));
        } finally { Context.exit(); }
    }

    synchronized String call(String rule, String jsonArgs) {
        Context context = enter();
        try {
            return Context.toString(invoke.call(context, scope, scope, new Object[]{rule, jsonArgs}));
        } finally {
            Context.exit();
        }
    }

    synchronized String assist(String rule, String jsonArgs) {
        Context context = enter();
        try {
            return Context.toString(invokeAssist.call(context, scope, scope, new Object[]{rule, jsonArgs}));
        } finally {
            Context.exit();
        }
    }

    synchronized String wiki(String rule, String jsonArgs) {
        Context context = enter();
        try {
            return Context.toString(invokeWiki.call(context, scope, scope, new Object[]{rule, jsonArgs}));
        } finally {
            Context.exit();
        }
    }

    synchronized Scriptable newVideoGate() {
        Context context = enter();
        try {
            return (Scriptable) createGate.call(context, scope, scope, new Object[]{});
        } finally {
            Context.exit();
        }
    }

    synchronized void resetVideoGate(Scriptable gate) {
        Context context = enter();
        try {
            Function reset = (Function) ScriptableObject.getProperty(gate, "reset");
            reset.call(context, scope, gate, new Object[]{});
        } finally {
            Context.exit();
        }
    }

    synchronized String pushVideoFrame(Scriptable gate, String jsonArgs) {
        Context context = enter();
        try {
            return Context.toString(pushFrame.call(context, scope, scope, new Object[]{gate, jsonArgs}));
        } finally {
            Context.exit();
        }
    }

    private Function function(Context context, String source) {
        return (Function) context.evaluateString(scope, source, "video-kernel-adapter", 1, null);
    }

    private static Context enter() {
        Context context = Context.enter();
        context.setInterpretedMode(true);
        context.setLanguageVersion(Context.VERSION_ES6);
        return context;
    }
}
