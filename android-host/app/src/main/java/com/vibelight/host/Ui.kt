package com.vibelight.host

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import com.vibelight.host.core.Palette

/** The few building blocks the three screens share, all painted from the chosen palette. */
class Ui(private val context: Context, val palette: Palette) {
    enum class Style { PRIMARY, SECONDARY, SELECTED }

    fun dp(value: Int) = (value * context.resources.displayMetrics.density).toInt()
    fun color(hex: String) = Color.parseColor(hex)

    fun shape(fill: String, stroke: String? = null, radius: Int = 13) = GradientDrawable().apply {
        cornerRadius = dp(radius).toFloat(); setColor(color(fill)); if (stroke != null) setStroke(dp(1), color(stroke))
    }

    fun text(value: CharSequence, size: Float = 14f, muted: Boolean = false, bold: Boolean = false) = TextView(context).apply {
        text = value; setTextSize(TypedValue.COMPLEX_UNIT_SP, size); setTextColor(color(if (muted) palette.muted else palette.text))
        if (bold) setTypeface(typeface, Typeface.BOLD)
        setLineSpacing(0f, 1.15f); setPadding(0, dp(3), 0, dp(3))
    }

    fun screenTitle(value: CharSequence) = text(value, 24f, bold = true).apply { setPadding(0, dp(4), 0, dp(10)) }

    fun heading(value: CharSequence) = text(value, 16f, bold = true)

    fun card(vararg views: View) = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL; background = shape(palette.surface, palette.border, 18); setPadding(dp(16), dp(12), dp(16), dp(14))
        for (view in views) addView(view)
        layoutParams = LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(14) }
    }

    fun button(value: CharSequence, style: Style = Style.SECONDARY, onClick: () -> Unit) = Button(context).apply {
        text = value; isAllCaps = false; setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f); stateListAnimator = null
        minHeight = dp(48); minimumHeight = dp(48); setPadding(dp(12), dp(8), dp(12), dp(8)); gravity = Gravity.CENTER
        val fill = if (style == Style.PRIMARY) palette.accent else palette.surface
        val border = if (style == Style.SECONDARY) palette.border else palette.accent
        setTextColor(color(if (style == Style.PRIMARY) palette.onAccent else if (style == Style.SELECTED) palette.accent else palette.text))
        if (style != Style.SECONDARY) setTypeface(typeface, Typeface.BOLD)
        isSelected = style == Style.SELECTED
        background = RippleDrawable(ColorStateList.valueOf(color(palette.border)), shape(fill, border), null)
        setOnClickListener { onClick() }
        layoutParams = LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) }
    }

    /** Buttons of equal width side by side. */
    fun buttons(vararg views: Button) = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        views.forEachIndexed { index, view ->
            addView(view, LinearLayout.LayoutParams(0, -1, 1f).apply { topMargin = dp(8); if (index > 0) marginStart = dp(8) })
        }
    }
}
